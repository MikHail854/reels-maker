/**
 * Picking sources (prd 3.1.1): folder pick (`<input webkitdirectory>`), multi-select, and
 * drag&drop of files and folders (recursive via `webkitGetAsEntry`). Produces `File` +
 * `relativePath` (prd 2.2: path from the folder pick, else the file name). Files are not read.
 */
import { AppError } from '@trip-pack/core';

/** A picked file with its path relative to the picked/dropped root. */
export type PickedFile = { readonly file: File; readonly relativePath: string };

/** Result of walking dropped entries. */
export type PickResult = {
  readonly files: ReadonlyArray<PickedFile>;
  /** Files or folders that could not be read (removed, no permission) and were skipped. */
  readonly skippedUnreadableCount: number;
};

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new AppError('E_CANCELLED', 'Picking cancelled');
}

/**
 * Files from an `<input type="file">` (folder pick with `webkitdirectory`, or multi-select).
 * `relativePath` = `webkitRelativePath` when the browser sets it, else the file name.
 */
export function pickedFromFileList(files: FileList | ReadonlyArray<File>): PickedFile[] {
  return Array.from(files, (file) => ({
    file,
    relativePath: file.webkitRelativePath === '' ? file.name : file.webkitRelativePath,
  }));
}

function isFileEntry(entry: FileSystemEntry): entry is FileSystemFileEntry {
  return entry.isFile;
}

function isDirectoryEntry(entry: FileSystemEntry): entry is FileSystemDirectoryEntry {
  return entry.isDirectory;
}

function entryFile(entry: FileSystemFileEntry): Promise<File> {
  return new Promise((resolve, reject) => {
    entry.file(resolve, reject);
  });
}

/** All children of a directory: `readEntries` returns batches until an empty array. */
async function readAllEntries(
  dir: FileSystemDirectoryEntry,
  signal: AbortSignal | undefined,
): Promise<FileSystemEntry[]> {
  const reader = dir.createReader();
  const out: FileSystemEntry[] = [];
  for (;;) {
    throwIfAborted(signal);
    const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => {
      reader.readEntries(resolve, reject);
    });
    if (batch.length === 0) return out;
    out.push(...batch);
  }
}

function pathOf(entry: FileSystemEntry): string {
  const full = entry.fullPath.replace(/^\/+/, '');
  return full === '' ? entry.name : full;
}

/**
 * Walks dropped entries depth-first (directories recursively) and returns their files.
 * Unreadable files/directories (permission, vanished) are skipped and counted.
 */
export async function pickedFromEntries(
  entries: ReadonlyArray<FileSystemEntry>,
  signal?: AbortSignal,
): Promise<PickResult> {
  const out: PickedFile[] = [];
  let skippedUnreadableCount = 0;
  const stack = [...entries].reverse();
  while (stack.length > 0) {
    throwIfAborted(signal);
    const entry = stack.pop();
    if (!entry) break;
    try {
      if (isFileEntry(entry)) {
        out.push({ file: await entryFile(entry), relativePath: pathOf(entry) });
      } else if (isDirectoryEntry(entry)) {
        // No spread: a folder with > 100k entries would overflow the argument list.
        for (const child of (await readAllEntries(entry, signal)).reverse()) stack.push(child);
      }
    } catch (e) {
      if (e instanceof AppError) throw e;
      skippedUnreadableCount++; // removed or no permission: skipped, not fatal
    }
  }
  return { files: out, skippedUnreadableCount };
}

/**
 * Files of a drop event (prd 3.1.1). Must be called synchronously inside the `drop` handler:
 * `DataTransferItem`s become unusable after the handler returns, so all entries are taken first.
 * Falls back to `dataTransfer.files` when `webkitGetAsEntry` is unavailable.
 */
export function pickedFromDataTransfer(
  dataTransfer: DataTransfer,
  signal?: AbortSignal,
): Promise<PickResult> {
  const entries: FileSystemEntry[] = [];
  const looseFiles: File[] = [];
  for (const item of Array.from(dataTransfer.items)) {
    if (item.kind !== 'file') continue;
    const entry = typeof item.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null;
    if (entry) entries.push(entry);
    else {
      const file = item.getAsFile();
      if (file) looseFiles.push(file);
    }
  }
  if (entries.length === 0 && looseFiles.length === 0) {
    return Promise.resolve({
      files: pickedFromFileList(dataTransfer.files),
      skippedUnreadableCount: 0,
    });
  }
  return pickedFromEntries(entries, signal).then((walked) => ({
    files: [...walked.files, ...pickedFromFileList(looseFiles)],
    skippedUnreadableCount: walked.skippedUnreadableCount,
  }));
}
