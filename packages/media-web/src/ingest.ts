/**
 * Ingest I/O (prd 3.1): reads metadata and partial hashes of the picked files and delegates every
 * decision to core — exact duplicates (`findExactDuplicates`), date range (`inDateRange`), count
 * limit and exclusion reasons (`core/ingest/limit`). Files are read only in small `Blob.slice`
 * ranges (prd 3.13).
 */
import {
  AppError,
  applyMediaLimit,
  type CaptureSource,
  compareCaptureOrder,
  type DateRange,
  type ExcludedItem,
  excludeReasonForError,
  findExactDuplicates,
  idsWithSharedSize,
  inDateRange,
  isAppError,
  MAX_MEDIA_FILES,
  maxFileBytes,
  type MediaItem,
  makeMediaItemId,
  type OffsetResolver,
  type PhotoFormat,
  toLocalWallMs,
  type VideoFormat,
} from '@trip-pack/core';

import { classifyFile } from './fileKind';
import {
  notHeifError,
  notPhotoError,
  orientedSize,
  readPhotoHeader,
  readPhotoSize,
} from './imageSize';
import { headTailHash } from './partialHash';
import { type PhotoMeta, readPhotoMeta } from './photoMeta';
import type { PickedFile } from './pick';
import { assertPhotoPixels } from './pixelLimit';
import { readVideoMeta } from './videoMeta';

/** Files whose metadata is read in parallel (small header reads, I/O bound). */
const DEFAULT_CONCURRENCY = 4;
const MS_PER_MIN = 60_000;

/** Ingest progress: `metadata` reads every accepted file, `hash` only same-size files. */
export type IngestProgress = {
  readonly phase: 'metadata' | 'hash';
  readonly done: number;
  readonly total: number;
};

/** Options of {@link ingest}. */
export type IngestOptions = {
  /** Capture date filter (prd 3.1.7); null/absent = all dates. */
  readonly dateRange?: DateRange | null;
  readonly signal?: AbortSignal;
  readonly onProgress?: (progress: IngestProgress) => void;
  /**
   * Accept video files (default true). False → videos are skipped and counted like files of
   * another type (prd 3.1.2), for a photo-only release.
   */
  readonly acceptVideo?: boolean;
  /** Files read in parallel; non-finite or < 1 falls back to the default (4). */
  readonly concurrency?: number;
  /**
   * Browser UTC offset at an instant; defaults to {@link browserOffsetMin}. One source for both
   * the EXIF-without-offset instant (prd 3.1.6, {@link wallInBrowserZone}) and `dateRange`
   * (prd 3.1.7).
   */
  readonly offsetResolver?: OffsetResolver;
};

/**
 * A per-item failure; the item is excluded and the run continues (reels-conventions §3).
 * `E_FILE_TOO_LARGE` → `unsupported`; `E_DECODE_FAILED` (unreadable file or malformed header) →
 * `decode_failed`. An unexpected failure (a bug, not bad input) is logged once and reported as
 * `E_INTERNAL` with `details.itemId`; its item is still excluded as `decode_failed` (the
 * `ExcludeReason` enum has no "internal" value), so one buggy file never blocks the trip. The UI
 * tells the two apart by `error.code`.
 */
export type ItemError = { readonly itemId: string; readonly error: AppError };

/**
 * Result of {@link ingest}. A file picked more than once (same item id = path + size + mtime, e.g.
 * a folder dropped twice) is dropped silently: it is neither an item nor counted anywhere.
 */
export type IngestResult = {
  /** Every ingested item (kept and excluded), in capture order; features are null. */
  readonly items: ReadonlyArray<MediaItem>;
  /** Original file of every item, by item id. */
  readonly files: ReadonlyMap<string, File>;
  /** Items excluded by ingest: `unsupported`, `decode_failed`, `out_of_range`, `exact_duplicate`. */
  readonly excluded: ReadonlyArray<ExcludedItem>;
  /** Kept items dated by `File.lastModified` (prd 2.3). */
  readonly undated: ReadonlyArray<string>;
  readonly itemErrors: ReadonlyArray<ItemError>;
  /** Run-level warnings (`E_TOO_MANY_FILES`). */
  readonly warnings: ReadonlyArray<AppError>;
  /** Files of other types, skipped silently but counted (prd 3.1.2). */
  readonly skippedOtherCount: number;
  /** OS/system files (sidecars, dot-files, files in dot-folders), not shown to the user. */
  readonly skippedSystemCount: number;
  /** Media files dropped by the 3000 limit (prd 3.1.3). */
  readonly droppedOverLimitCount: number;
};

/** Browser time zone offset (minutes east of UTC) at an instant, DST-aware. */
export function browserOffsetMin(epochMs: number): number {
  const offset = -new Date(epochMs).getTimezoneOffset();
  return offset === 0 ? 0 : offset; // normalize -0
}

/** Offsets around a wall time are probed this far before/after it (wider than any UTC offset). */
const PROBE_MS = 86_400_000;

/**
 * Epoch ms of a local wall time (prd 3.1.6: EXIF time without `OffsetTimeOriginal`) in the zone
 * described by `offsetResolver` — the same resolver that drives `dateRange` (prd 3.1.7), so both
 * agree. DST transitions are resolved deterministically, like ECMAScript `new Date(y, m, d, …)`
 * (Temporal "compatible"):
 * - spring-forward gap (wall time that never existed, e.g. 02:30 in Berlin on the last Sunday of
 *   March): read with the offset before the transition, i.e. moved forward by the gap
 *   (02:30 → 03:30 CEST = 01:30 UTC);
 * - fall-back overlap (wall time that happened twice): the earlier instant (first occurrence).
 *
 * @param wallMs local wall time written as UTC ms (`Date.UTC(y, m, d, hh, mm, ss)`)
 * @param offsetResolver browser UTC offset (minutes east) at an instant; defaults to the real zone
 */
export function wallInBrowserZone(
  wallMs: number,
  offsetResolver: OffsetResolver = browserOffsetMin,
): number {
  const before = offsetResolver(wallMs - PROBE_MS);
  const after = offsetResolver(wallMs + PROBE_MS);
  // An offset is valid when the instant it yields resolves back to the same offset.
  const valid = [before, after]
    .map((offsetMin) => ({ offsetMin, epochMs: wallMs - offsetMin * MS_PER_MIN }))
    .filter((c) => offsetResolver(c.epochMs) === c.offsetMin)
    .map((c) => c.epochMs);
  if (valid.length > 0) return Math.min(...valid); // overlap → earlier instant
  return wallMs - before * MS_PER_MIN; // gap → offset before the transition
}

type Accepted =
  | { readonly picked: PickedFile; readonly kind: 'photo'; readonly format: PhotoFormat }
  | { readonly picked: PickedFile; readonly kind: 'video'; readonly format: VideoFormat };

type Classified = { accepted: Accepted[]; other: number; system: number };

/** prd 3.1.2: accepted types; system files and other types are counted apart; repeated ids dropped. */
function classifyPicked(picked: ReadonlyArray<PickedFile>, acceptVideo: boolean): Classified {
  const out: Classified = { accepted: [], other: 0, system: 0 };
  const seen = new Set<string>();
  for (const p of picked) {
    const k = classifyFile(p.file.name, p.relativePath);
    if (k.kind === 'system') out.system++;
    else if (k.kind === 'other' || (k.kind === 'video' && !acceptVideo)) out.other++;
    else {
      const id = makeMediaItemId(p.relativePath, p.file.size, p.file.lastModified);
      if (seen.has(id)) continue; // the same file picked twice
      seen.add(id);
      out.accepted.push(k.kind === 'photo' ? { picked: p, ...k } : { picked: p, ...k });
    }
  }
  return out;
}

type Built = { readonly item: MediaItem; readonly error: AppError | null };

type Capture = { capturedAt: number; capturedAtSource: CaptureSource; tzOffsetMin: number | null };

function base(p: PickedFile, capture: Capture) {
  return {
    id: makeMediaItemId(p.relativePath, p.file.size, p.file.lastModified),
    fileName: p.file.name,
    relativePath: p.relativePath,
    sizeBytes: p.file.size,
    ...capture,
    features: null,
  };
}

function fileModified(p: PickedFile): Capture {
  return { capturedAt: p.file.lastModified, capturedAtSource: 'fileModified', tzOffsetMin: null };
}

/** DOMException names of expected file read failures (file moved/deleted, permission revoked). */
const READ_FAILURE_NAMES: ReadonlySet<string> = new Set([
  'NotReadableError',
  'NotFoundError',
  'NotAllowedError',
]);

/**
 * Maps a failure while reading one file to its item error (see {@link ItemError}): an AppError
 * is kept, a read DOMException becomes `E_DECODE_FAILED`, anything else is a bug → logged once
 * and wrapped into `E_INTERNAL` (reels-conventions §3).
 */
function asItemError(e: unknown, itemId: string): AppError {
  if (isAppError(e)) return e;
  if (e instanceof DOMException && READ_FAILURE_NAMES.has(e.name)) {
    return new AppError('E_DECODE_FAILED', 'File could not be read', { cause: e });
  }
  console.error(`[ingest] unexpected error while reading item ${itemId}`, e);
  return new AppError('E_INTERNAL', 'Unexpected error while reading a file', {
    cause: e,
    details: { itemId },
  });
}

/** prd 3.1.6: EXIF time (+offset, else the browser zone) → File.lastModified. */
function photoCapture(p: PickedFile, meta: PhotoMeta, offsetResolver: OffsetResolver): Capture {
  if (meta.wallMs === null) return fileModified(p);
  return {
    capturedAt:
      meta.tzOffsetMin === null
        ? wallInBrowserZone(meta.wallMs, offsetResolver)
        : meta.wallMs - meta.tzOffsetMin * MS_PER_MIN,
    capturedAtSource: 'exif',
    tzOffsetMin: meta.tzOffsetMin,
  };
}

/** Item without size metadata (oversize or unreadable file), dated by `capture`. */
function minimalItem(a: Accepted, capture: Capture = fileModified(a.picked)): MediaItem {
  const common = { ...base(a.picked, capture), width: 0, height: 0, gps: null };
  return a.kind === 'photo'
    ? { ...common, kind: 'photo', format: a.format, device: null }
    : { ...common, kind: 'video', format: a.format, device: null, durationSec: 0 };
}

/** prd 3.1.5–3.1.6 for a photo: EXIF time (+offset, else browser zone) → File.lastModified. */
async function buildPhoto(
  p: PickedFile,
  extFormat: PhotoFormat,
  offsetResolver: OffsetResolver,
): Promise<Built> {
  // EXIF and stored dimensions are independent until orientation is applied.
  const metadata = readPhotoMeta(p.file);
  let error: AppError | null = null;
  let stored = { widthPx: 0, heightPx: 0 };
  const header = await readPhotoHeader(p.file).catch(() => null);
  const sniff = header?.sniff ?? null;
  const format = sniff === 'notHeif' || sniff === null ? extFormat : sniff;
  try {
    // An ISO BMFF file that is not HEIF (AVIF named .heic) is not an accepted photo (prd 3.1.2).
    if (sniff === 'notHeif') throw notHeifError();
    // The content decides, never the extension: no photo signature → never decoded (prd 3.26.4).
    if (header && sniff === null) throw notPhotoError();
    stored = await (header ? header.size(format) : readPhotoSize(p.file, format));
    assertPhotoPixels(stored); // prd 3.26.1
  } catch (e) {
    error = asItemError(e, makeMediaItemId(p.relativePath, p.file.size, p.file.lastModified));
  }
  const meta = await metadata;
  const capture = photoCapture(p, meta, offsetResolver);
  // HEIF size already includes irot; EXIF Orientation is never applied on top (prd 2.2).
  const size = format === 'heic' ? stored : orientedSize(stored, meta.orientation);
  const item: MediaItem = {
    ...base(p, capture),
    kind: 'photo',
    format,
    width: size.widthPx,
    height: size.heightPx,
    gps: meta.gps,
    device: meta.device,
  };
  return { item, error };
}

/** prd 3.1.5–3.1.6 for a video: container creation time → File.lastModified. */
async function buildVideo(a: Accepted & { kind: 'video' }): Promise<Built> {
  const p = a.picked;
  try {
    const meta = await readVideoMeta(p.file);
    const capture: Capture =
      meta.createdAt === null
        ? fileModified(p)
        : {
            capturedAt: meta.createdAt,
            capturedAtSource: 'container',
            tzOffsetMin: meta.tzOffsetMin,
          };
    const item: MediaItem = {
      ...base(p, capture),
      kind: 'video',
      format: a.format,
      width: meta.widthPx,
      height: meta.heightPx,
      gps: meta.gps,
      device: meta.device,
      durationSec: meta.durationSec,
    };
    return { item, error: null };
  } catch (e) {
    const item = minimalItem(a);
    return { item, error: asItemError(e, item.id) };
  }
}

/**
 * prd 3.1.3 size limits are checked first: an oversize file gets `E_FILE_TOO_LARGE` and a minimal
 * item. An oversize photo still reads its EXIF date (at most `MAX_EXIF_BYTES`, never the
 * whole file) so `dateRange` can mark it `out_of_range` (prd 3.1.7); an oversize video reads
 * nothing.
 */
async function buildItem(a: Accepted, offsetResolver: OffsetResolver): Promise<Built> {
  const limitBytes = maxFileBytes(a.kind);
  if (a.picked.file.size > limitBytes) {
    const error = new AppError('E_FILE_TOO_LARGE', 'File exceeds the size limit', {
      details: { sizeBytes: a.picked.file.size, limitBytes, kind: a.kind },
    });
    const capture =
      a.kind === 'photo'
        ? photoCapture(a.picked, await readPhotoMeta(a.picked.file), offsetResolver)
        : undefined;
    return { item: minimalItem(a, capture), error };
  }
  return a.kind === 'photo' ? buildPhoto(a.picked, a.format, offsetResolver) : buildVideo(a);
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new AppError('E_CANCELLED', 'Ingest cancelled');
}

/** Pool size: a finite `concurrency` ≥ 1 (floored), else {@link DEFAULT_CONCURRENCY}. */
function poolSize(concurrency: number | undefined): number {
  return concurrency !== undefined && Number.isFinite(concurrency) && concurrency >= 1
    ? Math.floor(concurrency)
    : DEFAULT_CONCURRENCY;
}

/**
 * Maps `inputs` with at most `limit` tasks in flight, keeping the input order. The abort signal is
 * checked between files only: a file read already in flight finishes before `E_CANCELLED`.
 */
async function mapPool<T, R>(
  inputs: ReadonlyArray<T>,
  limit: number,
  signal: AbortSignal | undefined,
  task: (input: T) => Promise<R>,
  onDone: (done: number) => void,
): Promise<R[]> {
  const results = new Array<R>(inputs.length);
  let next = 0;
  let done = 0;
  const run = async (): Promise<void> => {
    for (let i = next++; i < inputs.length; i = next++) {
      throwIfAborted(signal);
      results[i] = await task(inputs[i] as T);
      onDone(++done);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, inputs.length)) }, run));
  throwIfAborted(signal);
  return results;
}

/**
 * Splits built items into per-item errors and `unsupported`/`decode_failed`/`out_of_range`.
 * prd 3.1.7: an item with a known capture date (EXIF/container) outside `dateRange` is
 * `out_of_range` even when it also has an item error — it is not part of the trip, so its error is
 * not reported. An item dated only by `File.lastModified` keeps its error.
 */
function applyItemRules(
  built: ReadonlyArray<Built>,
  dateRange: DateRange | null,
  offsetResolver: OffsetResolver,
): { excluded: ExcludedItem[]; itemErrors: ItemError[] } {
  const excluded: ExcludedItem[] = [];
  const itemErrors: ItemError[] = [];
  for (const { item, error } of built) {
    const outOfRange = !inDateRange(toLocalWallMs(item, offsetResolver), dateRange);
    const dated = item.capturedAtSource !== 'fileModified';
    if (outOfRange && (dated || !error)) {
      excluded.push({ itemId: item.id, reason: 'out_of_range' }); // prd 3.1.7
    } else if (error) {
      itemErrors.push({ itemId: item.id, error });
      excluded.push({ itemId: item.id, reason: excludeReasonForError(error.code) });
    }
  }
  return { excluded, itemErrors };
}

type HashOutcome = { readonly hash: string } | { readonly error: AppError };

/**
 * Partial hash of one file. A read failure (file vanished, `NotReadableError`) is an item error
 * (`E_DECODE_FAILED`), never a run failure; anything else is wrapped into `E_INTERNAL`.
 */
async function hashOne(file: File): Promise<HashOutcome> {
  try {
    return { hash: await headTailHash(file) };
  } catch (e) {
    if (isAppError(e) && e.code === 'E_DECODE_FAILED') return { error: e };
    if (isAppError(e)) throw e;
    throw new AppError('E_INTERNAL', 'Partial hash failed', { cause: e });
  }
}

type DuplicateOutcome = { excluded: ExcludedItem[]; itemErrors: ItemError[] };

/**
 * prd 3.1.4: hash only same-size files, decide in core. Unreadable files are excluded
 * `decode_failed` (with an `E_DECODE_FAILED` item error) and never take part in grouping.
 */
async function exactDuplicates(
  candidates: ReadonlyArray<MediaItem>,
  files: ReadonlyMap<string, File>,
  options: IngestOptions,
): Promise<DuplicateOutcome> {
  const toHash = new Set(idsWithSharedSize(candidates));
  const hashed = candidates.filter((c) => toHash.has(c.id));
  const outcomes = await mapPool(
    hashed,
    poolSize(options.concurrency),
    options.signal,
    (item) => hashOne(files.get(item.id) as File),
    (done) => options.onProgress?.({ phase: 'hash', done, total: hashed.length }),
  );
  const out: DuplicateOutcome = { excluded: [], itemErrors: [] };
  const records = [];
  for (const [i, item] of hashed.entries()) {
    const outcome = outcomes[i];
    if (outcome && 'error' in outcome) {
      out.itemErrors.push({ itemId: item.id, error: outcome.error });
      out.excluded.push({ itemId: item.id, reason: excludeReasonForError(outcome.error.code) });
    } else if (outcome) {
      records.push({ ...item, headTailHash: outcome.hash });
    }
  }
  out.excluded.push(...findExactDuplicates(records).duplicates);
  return out;
}

/**
 * Ingests picked files (prd 3.1). Order: size check → metadata → decode/date-range exclusions →
 * exact duplicates → 3000 limit on the remaining (analysable) items.
 *
 * @throws AppError `E_NO_VALID_MEDIA` when no item is left; `E_CANCELLED` on abort;
 *   `E_INTERNAL` on unexpected failures
 */
export async function ingest(
  picked: ReadonlyArray<PickedFile>,
  options: IngestOptions = {},
): Promise<IngestResult> {
  const offsetResolver = options.offsetResolver ?? browserOffsetMin;
  const classified = classifyPicked(picked, options.acceptVideo ?? true);
  const built = await mapPool(
    classified.accepted,
    poolSize(options.concurrency),
    options.signal,
    (a) => buildItem(a, offsetResolver),
    (done) => options.onProgress?.({ phase: 'metadata', done, total: classified.accepted.length }),
  );
  const files = new Map(
    built.map((b, i) => [b.item.id, classified.accepted[i]?.picked.file as File]),
  );
  const rules = applyItemRules(built, options.dateRange ?? null, offsetResolver);
  const excludedIds = new Set(rules.excluded.map((e) => e.itemId));
  const candidates = built.map((b) => b.item).filter((i) => !excludedIds.has(i.id));
  const dups = await exactDuplicates(candidates, files, options);
  return finish(
    classified,
    built.map((b) => b.item),
    files,
    [...rules.excluded, ...dups.excluded],
    [...rules.itemErrors, ...dups.itemErrors],
  );
}

function finish(
  classified: Classified,
  allItems: ReadonlyArray<MediaItem>,
  allFiles: ReadonlyMap<string, File>,
  excludedAll: ReadonlyArray<ExcludedItem>,
  itemErrors: ReadonlyArray<ItemError>,
): IngestResult {
  const excludedIds = new Set(excludedAll.map((e) => e.itemId));
  const kept = allItems.filter((i) => !excludedIds.has(i.id));
  const limit = applyMediaLimit(kept, excludedAll); // prd 3.1.3
  const items = allItems.filter((i) => !limit.leavingIds.has(i.id)).sort(compareCaptureOrder);
  const keptItems = items.filter((i) => !excludedIds.has(i.id));
  const warnings: AppError[] = [];
  if (limit.droppedCount > 0) {
    warnings.push(
      new AppError('E_TOO_MANY_FILES', 'Too many media files; extras dropped', {
        details: { total: kept.length, kept: keptItems.length, limit: MAX_MEDIA_FILES },
      }),
    );
  }
  if (keptItems.length === 0) {
    throw new AppError('E_NO_VALID_MEDIA', 'No media left after ingest', {
      details: {
        accepted: allItems.length,
        excluded: limit.excluded.length,
        skippedOther: classified.other,
        // A dot-prefixed root folder makes every file a system file (prd 3.1.2).
        skippedSystem: classified.system,
      },
    });
  }
  return {
    items,
    files: new Map(items.map((i) => [i.id, allFiles.get(i.id) as File])),
    excluded: limit.excluded,
    undated: keptItems.filter((i) => i.capturedAtSource === 'fileModified').map((i) => i.id),
    itemErrors: itemErrors.filter((e) => !limit.leavingIds.has(e.itemId)),
    warnings,
    skippedOtherCount: classified.other,
    skippedSystemCount: classified.system,
    droppedOverLimitCount: limit.droppedCount,
  };
}
