/**
 * Export I/O on the main thread: client-zip streaming (prd 2.4: ZIP store, no compression) and
 * File System Access directory export.
 *
 * SAFETY (prd 3.12.5–3.12.6): user files are read-only. The directory test writes ONLY inside a
 * NEW subfolder it creates (`trip-pack-spike-<timestamp>`, or `… (2)` if that name exists). It never
 * overwrites, moves or deletes anything. Originals are only read via `File.stream()`.
 */
import { makeZip } from 'client-zip';
import { round } from './stats';
import type { Extra } from './types';

export type ZipEntry = { name: string; input: Blob };

function zipEntries(jpegs: ReadonlyArray<Blob>): ZipEntry[] {
  return jpegs.map((input, i) => ({
    name: `carousel-${String(Math.floor(i / 10) + 1).padStart(2, '0')}/slide-${String((i % 10) + 1).padStart(2, '0')}.jpg`,
    input,
  }));
}

function zipStream(jpegs: ReadonlyArray<Blob>): ReadableStream<Uint8Array> {
  const lastModified = new Date();
  return makeZip(
    zipEntries(jpegs).map((e) => ({ ...e, lastModified, size: e.input.size })),
    { compress: false }, // prd 2.4: store
  );
}

/** Streams a ZIP of the given JPEGs (a) into nothing, (b) into a Blob (what "download ZIP" does). */
export async function benchZip(jpegs: ReadonlyArray<Blob>): Promise<Extra> {
  const inputBytes = jpegs.reduce((s, b) => s + b.size, 0);
  const t0 = performance.now();
  const reader = zipStream(jpegs).getReader();
  let streamed = 0;
  for (let r = await reader.read(); !r.done; r = await reader.read())
    streamed += r.value.byteLength;
  const toNullMs = performance.now() - t0;
  const t1 = performance.now();
  const blob = await new Response(zipStream(jpegs)).blob();
  const toBlobMs = performance.now() - t1;
  return {
    zipFiles: jpegs.length,
    zipInputMB: round(inputBytes / 1048576),
    zipMB: round(blob.size / 1048576),
    zipOverheadPct: round((100 * (streamed - inputBytes)) / Math.max(1, inputBytes), 2),
    zipStreamMs: round(toNullMs),
    zipStreamMBps: round(streamed / 1048576 / (toNullMs / 1000)),
    zipToBlobMs: round(toBlobMs),
    zipToBlobMBps: round(blob.size / 1048576 / (toBlobMs / 1000)),
  };
}

/** Triggers a browser download of a Blob (used for results files and optionally the ZIP). */
export function downloadBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

type DirPicker = (opts: { mode: 'readwrite'; id?: string }) => Promise<FileSystemDirectoryHandle>;

async function exists(dir: FileSystemDirectoryHandle, name: string): Promise<boolean> {
  for (const probe of [() => dir.getDirectoryHandle(name), () => dir.getFileHandle(name)]) {
    try {
      await probe();
      return true;
    } catch (e) {
      if (
        !(e instanceof DOMException) ||
        (e.name !== 'NotFoundError' && e.name !== 'TypeMismatchError')
      )
        throw e;
    }
  }
  return false;
}

/** `name`, or `name (2)`, `name (3)`… — the first name not present in `dir`. */
async function freeName(dir: FileSystemDirectoryHandle, name: string): Promise<string> {
  const dot = name.lastIndexOf('.');
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  let candidate = name;
  for (let i = 2; await exists(dir, candidate); i++) candidate = `${stem} (${i})${ext}`;
  return candidate;
}

async function newDir(
  parent: FileSystemDirectoryHandle,
  name: string,
): Promise<FileSystemDirectoryHandle> {
  return parent.getDirectoryHandle(await freeName(parent, name), { create: true });
}

async function newFile(
  dir: FileSystemDirectoryHandle,
  name: string,
): Promise<FileSystemWritableFileStream> {
  const handle = await dir.getFileHandle(await freeName(dir, name), { create: true });
  return handle.createWritable();
}

function stamp(): string {
  return new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
}

/** Must be called from a user gesture (click). */
export async function benchDirectory(
  jpegs: ReadonlyArray<Blob>,
  originals: ReadonlyArray<File>,
): Promise<Extra> {
  const picker = (window as unknown as { showDirectoryPicker?: DirPicker }).showDirectoryPicker;
  if (!picker) return { dirSupported: false };
  let root: FileSystemDirectoryHandle;
  try {
    root = await picker({ mode: 'readwrite', id: 'trip-pack-spike' });
  } catch (e) {
    return { dirSupported: true, dirResult: e instanceof DOMException ? e.name : 'error' };
  }
  const out: Extra = { dirSupported: true, dirResult: 'ok' };
  const t0 = performance.now();
  const sub = await newDir(root, `trip-pack-spike-${stamp()}`);
  out.dirCreateMs = round(performance.now() - t0);

  if (jpegs.length) {
    const t1 = performance.now();
    await zipStream(jpegs).pipeTo(await newFile(sub, 'carousels.zip'));
    const zipMs = performance.now() - t1;
    const bytes = jpegs.reduce((s, b) => s + b.size, 0);
    Object.assign(out, {
      dirZipMs: round(zipMs),
      dirZipMBps: round(bytes / 1048576 / (zipMs / 1000)),
    });

    const jdir = await newDir(sub, 'jpegs');
    const t2 = performance.now();
    for (const [i, b] of jpegs.entries()) {
      const w = await newFile(jdir, `slide-${String(i + 1).padStart(3, '0')}.jpg`);
      try {
        await w.write(b);
        await w.close();
      } catch (e) {
        await w.abort().catch(() => undefined); // discard the partial file; pipeTo() aborts by itself
        throw e;
      }
    }
    const jpegMs = performance.now() - t2;
    Object.assign(out, {
      dirJpegFiles: jpegs.length,
      dirJpegMs: round(jpegMs),
      dirJpegPerFileMs: round(jpegMs / jpegs.length),
    });
  }

  if (originals.length) {
    const odir = await newDir(sub, 'originals');
    const bytes = originals.reduce((s, f) => s + f.size, 0);
    const t3 = performance.now();
    for (const [i, f] of originals.entries()) {
      // Copy by streaming; the target name is synthetic (no user file names needed for the benchmark).
      const ext = f.name.includes('.') ? f.name.slice(f.name.lastIndexOf('.')) : '';
      await f
        .stream()
        .pipeTo(await newFile(odir, `original-${String(i + 1).padStart(4, '0')}${ext}`));
    }
    const copyMs = performance.now() - t3;
    Object.assign(out, {
      dirCopyFiles: originals.length,
      dirCopyMB: round(bytes / 1048576),
      dirCopyMs: round(copyMs),
      dirCopyMBps: round(bytes / 1048576 / (copyMs / 1000)),
    });
  }
  return out;
}
