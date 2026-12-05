/**
 * File classification by name and path (prd 3.1.2): accepted photo/video formats, OS/system files
 * (skipped silently and not counted) and everything else (skipped, counted).
 */
import type { PhotoFormat, VideoFormat } from '@trip-pack/core';

/** Classification of a picked file. */
export type FileKind =
  | { readonly kind: 'photo'; readonly format: PhotoFormat }
  | { readonly kind: 'video'; readonly format: VideoFormat }
  /** OS/system file: skipped and not counted (prd 3.1.2). */
  | { readonly kind: 'system' }
  /** Not an accepted type: skipped and counted ("пропущено N файлов другого типа"). */
  | { readonly kind: 'other' };

const EXTENSIONS: Readonly<Record<string, FileKind>> = {
  jpg: { kind: 'photo', format: 'jpeg' },
  jpeg: { kind: 'photo', format: 'jpeg' },
  heic: { kind: 'photo', format: 'heic' },
  heif: { kind: 'photo', format: 'heic' },
  png: { kind: 'photo', format: 'png' },
  webp: { kind: 'photo', format: 'webp' },
  mp4: { kind: 'video', format: 'mp4' },
  mov: { kind: 'video', format: 'mov' },
  m4v: { kind: 'video', format: 'm4v' },
};

/** Lower-cased Windows sidecar names (dot-prefixed names are covered by the dot rule). */
const SYSTEM_NAMES = new Set(['thumbs.db', 'desktop.ini']);

/**
 * True for OS/system files (prd 3.1.2): dot-prefixed names (macOS AppleDouble `._name` even with a
 * media extension, `.DS_Store`, Android `.trashed-*` / `.pending-*`), `Thumbs.db`, `desktop.ini`,
 * and any file inside a dot-prefixed folder of `relativePath` (Android `DCIM/.thumbnails/`).
 */
export function isSystemFile(fileName: string, relativePath: string = fileName): boolean {
  if (fileName.startsWith('.') || SYSTEM_NAMES.has(fileName.toLowerCase())) return true;
  const dirs = relativePath.split(/[\\/]/).slice(0, -1);
  return dirs.some((d) => d.startsWith('.') && d !== '.' && d !== '..');
}

/** Classifies a file by its base name and the folders of its relative path (prd 3.1.2). */
export function classifyFile(fileName: string, relativePath: string = fileName): FileKind {
  if (isSystemFile(fileName, relativePath)) return { kind: 'system' };
  const dot = fileName.lastIndexOf('.');
  if (dot <= 0) return { kind: 'other' };
  return EXTENSIONS[fileName.slice(dot + 1).toLowerCase()] ?? { kind: 'other' };
}
