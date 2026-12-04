/** File kinds accepted by Trip Pack (prd 3.1.2), plus `other` for everything we skip. */
export type FileKind = 'jpeg' | 'png' | 'webp' | 'heic' | 'mp4' | 'mov' | 'other';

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

/** Classifies a file by extension (prd 3.1.2). */
export function kindOf(name: string): FileKind {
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
