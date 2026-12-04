/**
 * File kinds accepted by Trip Pack (prd 3.1.2), plus `other` for everything we skip and `system`
 * for OS sidecar files (macOS AppleDouble `._*`, `.DS_Store`, Windows `Thumbs.db`/`desktop.ini`)
 * that are ignored at picking and never counted as media failures.
 */
export type FileKind = 'jpeg' | 'png' | 'webp' | 'heic' | 'mp4' | 'mov' | 'system' | 'other';

export const PHOTO_KINDS: ReadonlyArray<FileKind> = ['jpeg', 'png', 'webp', 'heic'];
export const VIDEO_KINDS: ReadonlyArray<FileKind> = ['mp4', 'mov'];

const EXT_TO_KIND: Readonly<Record<string, FileKind>> = {
  jpg: 'jpeg',
  jpeg: 'jpeg',
  png: 'png',
  webp: 'webp',
  heic: 'heic',
  heif: 'heic',
  mp4: 'mp4',
  m4v: 'mp4',
  mov: 'mov',
};

const SYSTEM_NAMES = new Set(['.ds_store', 'thumbs.db', 'desktop.ini']);

/** OS sidecar/system file (AppleDouble `._name`, `.DS_Store`, …) — not user media. */
export function isSystemFile(name: string): boolean {
  return name.startsWith('._') || SYSTEM_NAMES.has(name.toLowerCase());
}

/** Classifies a file by base name / extension (prd 3.1.2). */
export function kindOf(name: string): FileKind {
  if (isSystemFile(name)) return 'system';
  const dot = name.lastIndexOf('.');
  if (dot < 0) return 'other';
  return EXT_TO_KIND[name.slice(dot + 1).toLowerCase()] ?? 'other';
}

export function isPhoto(kind: FileKind): boolean {
  return PHOTO_KINDS.includes(kind);
}

export function isVideo(kind: FileKind): boolean {
  return VIDEO_KINDS.includes(kind);
}
