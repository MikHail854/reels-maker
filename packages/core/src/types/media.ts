import type { ItemFeatures } from './features';

/** Where `capturedAt` came from (prd 2.2, prd 3.1.6). `fileModified` items are "undated". */
export type CaptureSource = 'exif' | 'container' | 'fileModified';

/** Accepted photo formats (prd 3.1.2); `.jpg`/`.jpeg` → `jpeg`, `.heic`/`.heif` → `heic`. */
export const PHOTO_FORMATS = ['jpeg', 'heic', 'png', 'webp'] as const;
/** Accepted video formats (prd 3.1.2). */
export const VIDEO_FORMATS = ['mp4', 'mov', 'm4v'] as const;

/** Photo container format. */
export type PhotoFormat = (typeof PHOTO_FORMATS)[number];
/** Video container format. */
export type VideoFormat = (typeof VIDEO_FORMATS)[number];
/** Any accepted media format. */
export type MediaFormat = PhotoFormat | VideoFormat;

/** WGS84 coordinates in degrees. */
export type GeoPoint = { readonly lat: number; readonly lon: number };

type MediaItemBase = {
  /** `${relativePath}:${sizeBytes}:${lastModified}`, see {@link makeMediaItemId}. */
  readonly id: string;
  readonly fileName: string;
  /** Path from the folder pick; the file name for drag&drop / multi-select without folders. */
  readonly relativePath: string;
  readonly sizeBytes: number;
  /** Width in px after EXIF orientation / container rotation. */
  readonly width: number;
  /** Height in px after EXIF orientation / container rotation. */
  readonly height: number;
  /** Capture instant, epoch ms UTC (prd 3.1.6). */
  readonly capturedAt: number;
  readonly capturedAtSource: CaptureSource;
  /** Offset of local time from UTC in minutes (EXIF `OffsetTimeOriginal`), null when unknown. */
  readonly tzOffsetMin: number | null;
  readonly gps: GeoPoint | null;
  /**
   * Camera "Make Model" (photos: EXIF; videos: container). `null` when the file has no camera
   * `Make` — prd 3.3.1 uses this for "PNG without camera Make".
   */
  readonly device: string | null;
  /**
   * Analysis features; `null` until tier-1 analysis ran for the item, or when it could not be
   * analyzed at all (decode failure, video without a decodable poster — prd 3.2.3, 3.2.4).
   */
  readonly features: ItemFeatures | null;
};

/** A photo of the trip (prd 2.2). */
export type PhotoItem = MediaItemBase & {
  readonly kind: 'photo';
  readonly format: PhotoFormat;
};

/** A video of the trip (prd 2.2). */
export type VideoItem = MediaItemBase & {
  readonly kind: 'video';
  readonly format: VideoFormat;
  readonly durationSec: number;
};

/** One media file of the trip (prd 2.2), discriminated by `kind`. */
export type MediaItem = PhotoItem | VideoItem;

/**
 * Builds the stable item id `${relativePath}:${sizeBytes}:${lastModifiedMs}` (prd 2.2).
 * It keys the feature cache (prd 3.9.1) and plan overrides.
 *
 * @param lastModifiedMs `File.lastModified`, epoch ms
 */
export function makeMediaItemId(
  relativePath: string,
  sizeBytes: number,
  lastModifiedMs: number,
): string {
  return `${relativePath}:${sizeBytes}:${lastModifiedMs}`;
}
