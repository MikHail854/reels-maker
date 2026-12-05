/**
 * Directory export (prd 3.12.1, prd 3.12.6) through the File System Access API (Chromium).
 *
 * Safety rules (prd 3.12.5–3.12.6, CLAUDE.md "user files are read-only"):
 * - everything is written inside a **new** `<TripName>` sub-folder of the picked directory; a taken
 *   name (folder or file, case-insensitive) gets ` (2)`, ` (3)`…;
 * - an existing file is never opened for writing (checked before every create);
 * - nothing is ever removed, moved or renamed.
 */
import {
  type EntryWrittenCallback,
  type ExportEntries,
  type ExportEntry,
  toAsync,
} from './entries';
import { exportFailed, throwIfAborted, toExportError } from './errors';
import { MAX_NAME_SUFFIX } from './constants';
import { nameKey, uniqueName } from './naming';

type DirectoryPicker = (options: {
  readonly mode: 'readwrite';
  readonly id?: string;
}) => Promise<FileSystemDirectoryHandle>;

function directoryPicker(): DirectoryPicker | null {
  const picker = (globalThis as { readonly showDirectoryPicker?: unknown }).showDirectoryPicker;
  return typeof picker === 'function' ? (picker as DirectoryPicker).bind(globalThis) : null;
}

/** True when the browser can export into a directory (prd 2.4: sorted originals need it). */
export function supportsDirectoryExport(): boolean {
  return directoryPicker() !== null;
}

/**
 * Asks the user for the target directory (`showDirectoryPicker({ mode: 'readwrite' })`). Must be
 * called from a user gesture.
 *
 * @throws AppError `E_CANCELLED` (dialog dismissed), `E_EXPORT_FAILED` (`no_directory_api`,
 *   `permission`)
 */
export async function pickExportDirectory(): Promise<FileSystemDirectoryHandle> {
  const picker = directoryPicker();
  if (picker === null) {
    throw exportFailed('no_directory_api', 'showDirectoryPicker is not available');
  }
  try {
    return await picker({ mode: 'readwrite', id: 'trip-pack-export' });
  } catch (error) {
    throw toExportError(error, undefined, { target: 'picker' }, { abortIsCancel: true });
  }
}

const FILE_SYSTEM = { fileSystem: true } as const;

function isDomError(error: unknown, ...names: string[]): boolean {
  return error instanceof DOMException && names.includes(error.name);
}

/** Whether `name` exists in `dir` as a file or folder (never creates anything). */
async function entryExists(dir: FileSystemDirectoryHandle, name: string): Promise<boolean> {
  try {
    await dir.getFileHandle(name);
    return true;
  } catch (error) {
    if (isDomError(error, 'TypeMismatchError')) return true; // a folder of that name
    if (!isDomError(error, 'NotFoundError')) throw error;
  }
  return false;
}

async function isEmptyFolder(dir: FileSystemDirectoryHandle): Promise<boolean> {
  for await (const _name of dir.keys()) return false;
  return true;
}

async function listNameKeys(dir: FileSystemDirectoryHandle): Promise<Set<string>> {
  const keys = new Set<string>();
  for await (const name of dir.keys()) keys.add(nameKey(name));
  return keys;
}

/**
 * Creates the trip folder inside `parent`: `tripName`, or `tripName (2)`, `(3)`… when a file or
 * folder with that name exists (prd 3.12.6). Existing names are compared case-insensitively.
 *
 * @returns the new folder and its final name
 * @throws AppError `E_CANCELLED`, `E_EXPORT_FAILED` (`permission`, `not_found`, `name_exhausted`, …)
 */
export async function createTripFolder(
  parent: FileSystemDirectoryHandle,
  tripName: string,
  signal: AbortSignal,
): Promise<{ readonly handle: FileSystemDirectoryHandle; readonly name: string }> {
  try {
    const taken = await listNameKeys(parent);
    for (let attempt = 0; attempt < MAX_NAME_SUFFIX; attempt++) {
      throwIfAborted(signal);
      const name = uniqueName(tripName, taken, 'folder');
      // Re-check right before creating: `create: true` would silently reuse an existing folder.
      if (await entryExists(parent, name)) continue;
      const handle = await parent.getDirectoryHandle(name, { create: true });
      // Someone created it between the check and `create: true`: never write into it.
      if (!(await isEmptyFolder(handle))) continue;
      return { handle, name };
    }
  } catch (error) {
    throw toExportError(error, signal, { target: 'directory', path: tripName }, FILE_SYSTEM);
  }
  throw exportFailed('name_exhausted', 'No free trip folder name', { path: tripName });
}

/** Writes export entries below a trip folder created by {@link createTripFolder}. */
export class DirectoryWriter {
  private readonly root: FileSystemDirectoryHandle;
  private readonly folders = new Map<string, Promise<FileSystemDirectoryHandle>>();

  constructor(root: FileSystemDirectoryHandle) {
    this.root = root;
  }

  /**
   * Writes one file: creates the missing sub-folders, refuses an existing file (`file_exists`,
   * never overwritten — prd 3.12.6), streams `entry.data` into a new file and aborts the writable on
   * failure. A cancelled/failed file may stay behind (prd 3.12.3).
   *
   * @throws AppError `E_CANCELLED`, `E_EXPORT_FAILED`
   */
  async write(entry: ExportEntry, signal: AbortSignal): Promise<void> {
    const path = entry.path.join('/');
    const name = entry.path.at(-1);
    if (name === undefined) throw exportFailed('write_failed', 'Empty export path');
    try {
      throwIfAborted(signal);
      const dir = await this.folder(entry.path.slice(0, -1));
      if (await entryExists(dir, name)) {
        throw exportFailed('file_exists', 'Refusing to overwrite an existing file', { path });
      }
      const file = await dir.getFileHandle(name, { create: true });
      // Closes the check-then-create race: a file that appeared meanwhile is not ours.
      if ((await file.getFile()).size !== 0) {
        throw exportFailed('file_exists', 'Refusing to overwrite an existing file', { path });
      }
      const writable = await file.createWritable();
      try {
        await entry.data.stream().pipeTo(writable, { signal });
      } catch (error) {
        await writable.abort(error).catch(() => undefined); // pipeTo may have aborted it already
        throw error;
      }
    } catch (error) {
      throw toExportError(error, signal, { target: 'directory', path }, FILE_SYSTEM);
    }
  }

  private folder(segments: ReadonlyArray<string>): Promise<FileSystemDirectoryHandle> {
    if (segments.length === 0) return Promise.resolve(this.root);
    const key = segments.join('/');
    let pending = this.folders.get(key);
    if (pending === undefined) {
      const name = segments.at(-1) as string;
      pending = this.folder(segments.slice(0, -1)).then((parent) =>
        // Only folders inside our own new trip folder are created/reused here.
        parent.getDirectoryHandle(name, { create: true }),
      );
      this.folders.set(key, pending);
      pending.catch(() => this.folders.delete(key));
    }
    return pending;
  }
}

/** Options of {@link writeDirectory}. */
export type WriteDirectoryOptions = {
  readonly signal: AbortSignal;
  readonly onEntryWritten?: EntryWrittenCallback;
};

/**
 * Writes `entries` one by one into `root` (a folder from {@link createTripFolder}).
 *
 * @throws AppError `E_CANCELLED`, `E_EXPORT_FAILED`, or the error an entry producer raised
 */
export async function writeDirectory(
  root: FileSystemDirectoryHandle,
  entries: ExportEntries,
  options: WriteDirectoryOptions,
): Promise<void> {
  const writer = new DirectoryWriter(root);
  for await (const entry of toAsync(entries)) {
    await writer.write(entry, options.signal);
    options.onEntryWritten?.(entry);
  }
  throwIfAborted(options.signal);
}
