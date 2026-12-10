import {
  type Chapter,
  EMPTY_PLAN_OVERRIDES,
  IDENTITY_COLOR,
  type PlanOverrides,
  chapterStartWallResolver,
  type Look,
  parseTripPlan,
  type Slide,
  type SlideFormat,
  type TripPlan,
  type TripSummary,
} from '@trip-pack/core';
import type { RenderSlideRequest } from '@trip-pack/render-web';

import { type CarouselJob, type SlideJpegRenderer, listCarousels } from '../src/exportCarousels';
import type { DecodeSource, ExportSource } from '../src/sources';

// --- plans -------------------------------------------------------------------------------------

const DAY_MS = 86_400_000;
/** 2024-05-12 12:00 UTC. */
export const TRIP_START_MS = Date.UTC(2024, 4, 12, 12);

/** A `crop` slide with a 4:5 window of a 3:4 portrait source (neutral colour). */
export function cropSlide(itemId: string): Slide {
  return {
    itemId,
    mode: 'crop',
    crop: { x: 0, y: 0.0625, w: 1, h: 0.9375 },
    color: IDENTITY_COLOR,
  };
}

/** A `fit` slide (full frame). */
export function fitSlide(itemId: string): Slide {
  return {
    itemId,
    mode: 'fit',
    crop: { x: 0, y: 0, w: 1, h: 1 },
    color: IDENTITY_COLOR,
  };
}

/**
 * A slide framed for `format` from a 3:4 portrait source (prd 3.22.3): 4:5 → {@link cropSlide},
 * 3:4 and `original` → the full frame, 1:1 → the centred square window.
 */
export function slideFor(format: SlideFormat, itemId: string): Slide {
  if (format === '4:5') return cropSlide(itemId);
  const crop = format === '1:1' ? { x: 0, y: 0.125, w: 1, h: 0.75 } : { x: 0, y: 0, w: 1, h: 1 };
  return { itemId, mode: 'crop', crop, color: IDENTITY_COLOR };
}

/** Chapter spec of {@link makePlan}. */
export type ChapterSpec = {
  readonly id: string;
  readonly title: string;
  readonly photos: ReadonlyArray<string>;
  readonly videos?: ReadonlyArray<string>;
  /** Slide ids (subset of photos); none → `carousel = null`. */
  readonly slides?: ReadonlyArray<string>;
};

function chapter(spec: ChapterSpec, index: number, format: SlideFormat): Chapter {
  const slides = spec.slides ?? [];
  return {
    id: spec.id,
    title: spec.title,
    place: null,
    dateFrom: TRIP_START_MS + index * DAY_MS,
    dateTo: TRIP_START_MS + index * DAY_MS + 3_600_000,
    itemIds: [...spec.photos],
    videoIds: [...(spec.videos ?? [])],
    carousel:
      slides.length === 0
        ? null
        : {
            coverId: slides[0] as string,
            slides: slides.map((id) => slideFor(format, id)),
            coverOptions: slides.slice(0, 5),
          },
    alternates: [],
  };
}

/** A schema-valid TripPlan (validated with `parseTripPlan`). */
export function makePlan(
  chapters: ReadonlyArray<ChapterSpec>,
  options: {
    readonly summarySlides?: ReadonlyArray<string>;
    readonly excluded?: ReadonlyArray<string>;
    readonly look?: Look;
    /** Slide format (default 4:5); chapter slides are framed for it ({@link slideFor}). */
    readonly format?: SlideFormat;
  } = {},
): TripPlan {
  const summarySlides = options.summarySlides ?? [];
  const format = options.format ?? '4:5';
  const summary: TripSummary | null =
    summarySlides.length === 0
      ? null
      : {
          title: 'Итоги поездки',
          carousel: {
            coverId: summarySlides[0] as string,
            slides: summarySlides.map((id) => fitSlide(id)),
            coverOptions: summarySlides.slice(0, 5),
          },
          alternates: [],
        };
  return parseTripPlan({
    version: 1,
    seed: 1,
    look: options.look ?? 'natural',
    carouselSize: 10,
    format,
    chapters: chapters.map((spec, i) => chapter(spec, i, format)),
    summary,
    excluded: (options.excluded ?? []).map((itemId) => ({ itemId, reason: 'blurry' })),
    undated: [],
    suspects: [],
  });
}

/** Overrides with the given carousel edits (`excludedFromExport`, `title`) and `carouselOrder`. */
export function overridesWith(
  carousels: PlanOverrides['carousels'],
  carouselOrder?: ReadonlyArray<string>,
): PlanOverrides {
  return {
    ...EMPTY_PLAN_OVERRIDES,
    carousels,
    ...(carouselOrder === undefined ? {} : { carouselOrder }),
  };
}

/**
 * Carousel jobs of `plan` in publication order (prd 3.22.7.3); chapter start walls in UTC (the
 * test plans start a chapter per day at 12:00 UTC, so every chapter is its own day group).
 */
export function jobsOf(
  plan: TripPlan,
  overrides: PlanOverrides = EMPTY_PLAN_OVERRIDES,
): CarouselJob[] {
  return listCarousels(plan, overrides, chapterStartWallResolver(new Map(), 0));
}

// --- sources -----------------------------------------------------------------------------------

/** A photo source with fake bytes (decoding is mocked). */
export function fakePhoto(name: string, widthPx = 3000, heightPx = 4000): ExportSource {
  return {
    file: new File([`photo:${name}`], name, { type: 'image/jpeg' }),
    kind: 'photo',
    widthPx,
    heightPx,
  };
}

/** A video source with fake bytes. */
export function fakeVideo(name: string): ExportSource {
  return {
    file: new File([`video:${name}`], name, { type: 'video/mp4' }),
    kind: 'video',
    widthPx: 1920,
    heightPx: 1080,
  };
}

/** Real JPEG bytes: a `widthPx`×`heightPx` image, left half red, right half blue. */
export async function makeJpeg(
  widthPx: number,
  heightPx: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const canvas = new OffscreenCanvas(widthPx, heightPx);
  const ctx = canvas.getContext('2d');
  if (ctx === null) throw new Error('no 2d context');
  ctx.fillStyle = 'rgb(255,0,0)';
  ctx.fillRect(0, 0, widthPx / 2, heightPx);
  ctx.fillStyle = 'rgb(0,0,255)';
  ctx.fillRect(widthPx / 2, 0, widthPx / 2, heightPx);
  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.95 });
  return new Uint8Array(await blob.arrayBuffer());
}

/**
 * Inserts an EXIF APP1 segment right after SOI: IFD0 with `Make` = `make` and `Orientation`.
 * Synthetic metadata for the "no metadata in exported JPEG" and orientation tests.
 */
export function withExif(
  jpeg: Uint8Array,
  make: string,
  orientation: number,
): Uint8Array<ArrayBuffer> {
  const makeBytes = new TextEncoder().encode(`${make}\0`);
  const ifdOffset = 8;
  const dataOffset = ifdOffset + 2 + 2 * 12 + 4;
  const tiff = new Uint8Array(dataOffset + makeBytes.length);
  const v = new DataView(tiff.buffer);
  tiff.set([0x4d, 0x4d, 0x00, 0x2a]); // "MM", 42 (big-endian TIFF)
  v.setUint32(4, ifdOffset);
  v.setUint16(ifdOffset, 2); // entries, sorted by tag
  v.setUint16(ifdOffset + 2, 0x010f); // Make
  v.setUint16(ifdOffset + 4, 2); // ASCII
  v.setUint32(ifdOffset + 6, makeBytes.length);
  v.setUint32(ifdOffset + 10, dataOffset);
  v.setUint16(ifdOffset + 14, 0x0112); // Orientation
  v.setUint16(ifdOffset + 16, 3); // SHORT
  v.setUint32(ifdOffset + 18, 1);
  v.setUint16(ifdOffset + 22, orientation);
  v.setUint32(ifdOffset + 26, 0); // no next IFD
  tiff.set(makeBytes, dataOffset);
  const payload = new Uint8Array([...new TextEncoder().encode('Exif\0\0'), ...tiff]);
  const segment = new Uint8Array(4 + payload.length);
  segment.set([0xff, 0xe1, (payload.length + 2) >> 8, (payload.length + 2) & 0xff]);
  segment.set(payload, 4);
  const out = new Uint8Array(jpeg.length + segment.length);
  out.set(jpeg.subarray(0, 2));
  out.set(segment, 2);
  out.set(jpeg.subarray(2), 2 + segment.length);
  return out;
}

/** Markers of the JPEG header segments, from SOI up to SOS (e.g. `0xe0` for APP0). */
export function jpegHeaderMarkers(bytes: Uint8Array): number[] {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new Error('not a JPEG');
  const markers: number[] = [];
  let i = 2;
  while (i + 4 <= bytes.length) {
    if (bytes[i] !== 0xff) throw new Error(`bad marker at ${i}`);
    const marker = bytes[i + 1] as number;
    markers.push(marker);
    if (marker === 0xda) break; // SOS: entropy-coded data follows
    i += 2 + (((bytes[i + 2] as number) << 8) | (bytes[i + 3] as number));
  }
  return markers;
}

/** Whether `haystack` contains the ASCII `needle`. */
export function containsAscii(haystack: Uint8Array, needle: string): boolean {
  const n = new TextEncoder().encode(needle);
  outer: for (let i = 0; i + n.length <= haystack.length; i++) {
    for (let j = 0; j < n.length; j++) if (haystack[i + j] !== n[j]) continue outer;
    return true;
  }
  return false;
}

// --- mocks -------------------------------------------------------------------------------------

/** Resolves with the error a promise rejects with; fails the test when it fulfils. */
export async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

/** A promise with its resolver. */
export function deferred(): { readonly promise: Promise<void>; readonly resolve: () => void } {
  let resolve: () => void = () => {};
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/**
 * Decoder mock: a small bitmap per call; records requests and the bitmaps it handed out.
 * `fail(itemId)` returning an error makes that decode reject (`failed` resolves then).
 */
export function mockDecoder(options: { readonly fail?: (itemId: string) => unknown } = {}): {
  readonly decode: DecodeSource;
  readonly requests: Array<{ itemId: string; widthPx: number; heightPx: number }>;
  readonly bitmaps: ImageBitmap[];
  /** Resolves when the first decode failed. */
  readonly failed: Promise<void>;
} {
  const requests: Array<{ itemId: string; widthPx: number; heightPx: number }> = [];
  const bitmaps: ImageBitmap[] = [];
  const failed = deferred();
  return {
    requests,
    bitmaps,
    failed: failed.promise,
    decode: async (itemId, target) => {
      requests.push({ itemId, ...target });
      const failure = options.fail?.(itemId);
      if (failure !== undefined) {
        failed.resolve();
        throw failure as Error;
      }
      const bitmap = await createImageBitmap(new ImageData(4, 4));
      bitmaps.push(bitmap);
      return bitmap;
    },
  };
}

/** True when every bitmap is closed (a closed ImageBitmap reports 0×0). */
export function allClosed(bitmaps: ReadonlyArray<ImageBitmap>): boolean {
  return bitmaps.every((b) => b.width === 0 && b.height === 0);
}

/** Options of {@link mockRenderer}. */
export type MockRendererOptions = {
  /** Returning an error makes that render reject. */
  readonly fail?: (request: RenderSlideRequest) => unknown;
  /** Awaited before the render settles (to order events across slides). */
  readonly hold?: (request: RenderSlideRequest) => Promise<void>;
  /**
   * Deterministic concurrency probe: each render waits until `count` renders are in flight (or
   * all `total` renders have started), so a correct bound reaches exactly `count`.
   */
  readonly barrier?: { readonly count: number; readonly total: number };
};

/** Renderer mock: closes the bitmap (ownership), returns `jpeg:<itemId>` bytes; tracks concurrency. */
export function mockRenderer(options: MockRendererOptions = {}): SlideJpegRenderer & {
  readonly calls: RenderSlideRequest[];
  readonly maxInFlight: () => number;
  readonly inFlight: () => number;
} {
  const calls: RenderSlideRequest[] = [];
  const waiting: Array<() => void> = [];
  let inFlight = 0;
  let max = 0;
  const releaseIfReady = (): void => {
    const { barrier } = options;
    if (barrier === undefined) return;
    if (inFlight >= barrier.count || calls.length >= barrier.total) {
      waiting.splice(0).forEach((release) => release());
    }
  };
  return {
    calls,
    maxInFlight: () => max,
    inFlight: () => inFlight,
    renderToJpeg: async (request) => {
      calls.push(request);
      inFlight += 1;
      max = Math.max(max, inFlight);
      try {
        if (options.barrier !== undefined) {
          const gate = new Promise<void>((resolve) => waiting.push(resolve));
          releaseIfReady();
          await gate;
        }
        await new Promise((resolve) => setTimeout(resolve, 0));
        await options.hold?.(request);
        const failure = options.fail?.(request);
        if (failure !== undefined) throw failure as Error;
        return new Blob([`jpeg:${request.slide.itemId}`], { type: 'image/jpeg' });
      } finally {
        inFlight -= 1;
        request.bitmap.close();
      }
    },
  };
}

// --- ZIP reader --------------------------------------------------------------------------------

/** One entry of a parsed ZIP. */
export type ZipEntry = {
  readonly name: string;
  readonly method: number;
  readonly utf8: boolean;
  readonly data: Uint8Array<ArrayBuffer>;
  readonly crcOk: boolean;
  /** DOS modification time and date of the central header (local time). */
  readonly dosTime: number;
  readonly dosDate: number;
};

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

/** CRC-32 (ZIP polynomial). */
export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = (CRC_TABLE[(c ^ b) & 0xff] as number) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Minimal reader of a non-ZIP64 archive via its central directory (stored entries only). */
export function readZip(bytes: Uint8Array<ArrayBuffer>): ZipEntry[] {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = bytes.length - 22;
  while (eocd >= 0 && v.getUint32(eocd, true) !== 0x06054b50) eocd--;
  if (eocd < 0) throw new Error('no end of central directory');
  const count = v.getUint16(eocd + 10, true);
  let p = v.getUint32(eocd + 16, true);
  const decoder = new TextDecoder();
  const entries: ZipEntry[] = [];
  for (let i = 0; i < count; i++) {
    if (v.getUint32(p, true) !== 0x02014b50) throw new Error('bad central header');
    const flags = v.getUint16(p + 8, true);
    const method = v.getUint16(p + 10, true);
    const dosTime = v.getUint16(p + 12, true);
    const dosDate = v.getUint16(p + 14, true);
    const crc = v.getUint32(p + 16, true);
    const size = v.getUint32(p + 20, true);
    const nameLen = v.getUint16(p + 28, true);
    const extraLen = v.getUint16(p + 30, true);
    const commentLen = v.getUint16(p + 32, true);
    const local = v.getUint32(p + 42, true);
    const name = decoder.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    if (v.getUint32(local, true) !== 0x04034b50) throw new Error('bad local header');
    const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
    const data = bytes.slice(start, start + size);
    const utf8 = (flags & 0x800) !== 0;
    entries.push({ name, method, utf8, data, crcOk: crc32(data) === crc, dosTime, dosDate });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

// --- files and directories ---------------------------------------------------------------------

/** Bytes of a Blob. */
export async function bytesOf(blob: Blob): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await blob.arrayBuffer());
}

/** Text of a Blob. */
export function textOf(blob: Blob): Promise<string> {
  return blob.text();
}

/** SHA-256 hex of a Blob. */
export async function sha256(blob: Blob): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Recursive listing: path → `dir` or `<size>:<sha256>` for files. */
export async function snapshot(
  dir: FileSystemDirectoryHandle,
  prefix = '',
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for await (const [name, handle] of dir.entries()) {
    const path = `${prefix}${name}`;
    if (handle.kind === 'directory') {
      out.set(path, 'dir');
      for (const [p, h] of await snapshot(handle, `${path}/`)) out.set(p, h);
    } else {
      const file = await handle.getFile();
      out.set(path, `${file.size}:${await sha256(file)}`);
    }
  }
  return out;
}

/** Writes `data` into a new file `name` of `dir` (test setup only). */
export async function putFile(
  dir: FileSystemDirectoryHandle,
  name: string,
  data: BlobPart,
): Promise<File> {
  const handle = await dir.getFileHandle(name, { create: true });
  const writable = await handle.createWritable();
  await writable.write(new Blob([data]));
  await writable.close();
  return handle.getFile();
}

/** A fresh, uniquely named directory inside the origin-private file system. */
export async function opfsTestDir(label: string): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(`${label}-${crypto.randomUUID()}`, { create: true });
}

/** Removes a directory created by {@link opfsTestDir}. */
export async function removeOpfsTestDir(dir: FileSystemDirectoryHandle): Promise<void> {
  const root = await navigator.storage.getDirectory();
  await root.removeEntry(dir.name, { recursive: true });
}

/** Faults of {@link FakeDirectory}. */
export type FakeFaults = {
  /** DOMException name thrown by `getDirectoryHandle(…, { create: true })`. */
  readonly createDir?: string;
  /** DOMException name thrown by every write of a created file. */
  readonly write?: string;
  /**
   * Names another writer creates "concurrently": the existence check sees nothing, but
   * `create: true` returns an entry that already has content (a folder with a file, a non-empty file).
   */
  readonly racing?: ReadonlySet<string>;
};

/**
 * In-memory stand-in for a picked directory whose operations can fail with a DOMException
 * (permission / quota) or race with another writer, which OPFS cannot simulate.
 */
export class FakeDirectory {
  readonly kind = 'directory';
  readonly children = new Map<string, FakeDirectory | FakeFile>();
  constructor(
    readonly name: string,
    readonly faults: FakeFaults = {},
  ) {}

  asHandle(): FileSystemDirectoryHandle {
    return this as unknown as FileSystemDirectoryHandle;
  }

  async *keys(): AsyncGenerator<string> {
    await Promise.resolve();
    yield* this.children.keys();
  }

  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<FakeDirectory> {
    const child = this.children.get(name);
    if (child instanceof FakeDirectory) return Promise.resolve(child);
    if (child !== undefined) return Promise.reject(new DOMException('file', 'TypeMismatchError'));
    if (options?.create !== true) return Promise.reject(new DOMException('no', 'NotFoundError'));
    if (this.faults.createDir !== undefined) {
      return Promise.reject(new DOMException('denied', this.faults.createDir));
    }
    const dir = new FakeDirectory(name, this.faults);
    if (this.faults.racing?.has(name) === true) {
      dir.children.set('theirs.txt', new FakeFile('theirs.txt', undefined, ['theirs']));
    }
    this.children.set(name, dir);
    return Promise.resolve(dir);
  }

  getFileHandle(name: string, options?: { create?: boolean }): Promise<FakeFile> {
    const child = this.children.get(name);
    if (child instanceof FakeFile) return Promise.resolve(child);
    if (child !== undefined) return Promise.reject(new DOMException('dir', 'TypeMismatchError'));
    if (options?.create !== true) return Promise.reject(new DOMException('no', 'NotFoundError'));
    const racing = this.faults.racing?.has(name) === true;
    const file = new FakeFile(name, this.faults.write, racing ? ['theirs'] : []);
    this.children.set(name, file);
    return Promise.resolve(file);
  }
}

/** File of {@link FakeDirectory}. */
export class FakeFile {
  readonly kind = 'file';
  readonly chunks: BlobPart[];
  constructor(
    readonly name: string,
    private readonly writeFault: string | undefined,
    initial: ReadonlyArray<string> = [],
  ) {
    this.chunks = [...initial];
  }

  getFile(): Promise<File> {
    return Promise.resolve(new File(this.chunks, this.name));
  }

  createWritable(): Promise<WritableStream<Uint8Array>> {
    const fault = this.writeFault;
    return Promise.resolve(
      new WritableStream<Uint8Array>({
        write: (chunk) => {
          if (fault !== undefined) throw new DOMException('write failed', fault);
          this.chunks.push(new Uint8Array(chunk));
        },
      }),
    );
  }
}
