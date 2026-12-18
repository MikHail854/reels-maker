/**
 * Sources of the pick screen (prd 3.27): every pick or drop adds to the selection. A source is one
 * folder (picked or dropped) or the group of separately picked files. Pure functions over immutable
 * lists; the store keeps the list and the flat `picked` derived from it.
 */
import { makeMediaItemId } from '@trip-pack/core';
import { classifyFile, type PickedFile } from '@trip-pack/media-web';

import { FEATURES } from './features';

/** One source of the selection; a file belongs to exactly one source. */
export type PickSource = {
  /** Unique within the selection (React key, argument of {@link removeSource}). */
  readonly id: number;
  /** Root folder name; null = separately picked files. */
  readonly folder: string | null;
  /** Never empty. */
  readonly files: ReadonlyArray<PickedFile>;
};

/** Same identity as ingest (path, size, modification time): a file picked twice counts once. */
function fileId(p: PickedFile): string {
  return makeMediaItemId(p.relativePath, p.file.size, p.file.lastModified);
}

function rootFolder(p: PickedFile): string | null {
  const slash = p.relativePath.indexOf('/');
  return slash <= 0 ? null : p.relativePath.slice(0, slash);
}

function groupByRoot(files: ReadonlyArray<PickedFile>): Map<string | null, PickedFile[]> {
  const groups = new Map<string | null, PickedFile[]>();
  for (const file of files) {
    const root = rootFolder(file);
    const group = groups.get(root);
    if (group) group.push(file);
    else groups.set(root, [file]);
  }
  return groups;
}

/**
 * Adds picked files to the selection, skipping files that are already in it (prd 3.27.1–27.3).
 * Separate files share one source. A folder extends a source of the same name only when they have
 * a file in common (the same folder picked again); else it is a new source, since two disks may
 * both hold a `DCIM`. Returns `sources` itself when nothing is new.
 */
export function addToSources(
  sources: ReadonlyArray<PickSource>,
  files: ReadonlyArray<PickedFile>,
): ReadonlyArray<PickSource> {
  const owner = new Map<string, number>();
  for (const s of sources) for (const f of s.files) owner.set(fileId(f), s.id);
  const out = [...sources];
  let changed = false;
  let nextId = sources.reduce((max, s) => Math.max(max, s.id), 0) + 1;
  for (const [folder, group] of groupByRoot(files)) {
    const id = nextId++;
    const fresh: PickedFile[] = [];
    let target = folder === null ? sources.find((s) => s.folder === null)?.id : undefined;
    for (const file of group) {
      const key = fileId(file);
      const known = owner.get(key);
      if (known === undefined) {
        owner.set(key, id);
        fresh.push(file);
      } else if (known !== id) target ??= known;
    }
    if (fresh.length === 0) continue;
    changed = true;
    const index = out.findIndex((s) => s.id === target);
    const existing = out[index];
    if (existing) out[index] = { ...existing, files: existing.files.concat(fresh) };
    else out.push({ id, folder, files: fresh });
  }
  return changed ? out : sources;
}

/** The selection without the source `id`. */
export function removeSource(
  sources: ReadonlyArray<PickSource>,
  id: number,
): ReadonlyArray<PickSource> {
  return sources.filter((s) => s.id !== id);
}

/** All files of the selection, in the order they were added. */
export function filesOfSources(sources: ReadonlyArray<PickSource>): ReadonlyArray<PickedFile> {
  return sources.flatMap((s) => s.files);
}

/**
 * Files ingest would accept by name (prd 3.1.2): what the 3000 limit is compared with. Videos
 * count only while `FEATURES.video` is on (the same switch as ingest's `acceptVideo`).
 */
export function countMediaFiles(
  files: ReadonlyArray<PickedFile>,
  acceptVideo: boolean = FEATURES.video,
): number {
  let count = 0;
  for (const { file, relativePath } of files) {
    const { kind } = classifyFile(file.name, relativePath);
    if (kind === 'photo' || (kind === 'video' && acceptVideo)) count++;
  }
  return count;
}
