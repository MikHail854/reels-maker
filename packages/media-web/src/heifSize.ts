/**
 * Display size of a HEIF/HEIC image from its boxes: primary item (`pitm`) → its `ispe` (image
 * spatial extents) and transform properties (`clap`, `irot`, `imir`) in `ipma` order — the same
 * geometry the decoders output (`heifMeta.ts`, `orientation.ts`). EXIF `Orientation` is NOT applied:
 * in HEIF the transform properties are authoritative and decoders apply them (prd 2.2: size after
 * orientation, applied once). `imir` does not change the size.
 *
 * Only box headers and the `meta` box are read (via `Blob.slice`); `mdat` may precede `meta`.
 * All reads are bounds-checked (`E_DECODE_FAILED`).
 */
import { malformed } from './bytes';
import { type HeifMeta, heifItem, itemSpatialExtent, readHeifMeta } from './heifMeta';
import { heifTransformPlan } from './orientation';
import { assertPhotoPixels } from './pixelLimit';

/** Image size after the transforms of the primary item. */
export type HeifSize = {
  readonly widthPx: number;
  readonly heightPx: number;
  /** Counter-clockwise rotation from `irot`: 0/90/180/270 (sum when several). */
  readonly rotationDeg: number;
};

/**
 * Display size of a parsed HEIF primary item (see {@link readHeifSize}).
 *
 * @throws AppError `E_FILE_TOO_LARGE` when the coded size (before `clap`) exceeds the pixel limit
 */
export function heifDisplaySize(meta: HeifMeta, itemId: number = meta.primaryId): HeifSize {
  const item = heifItem(meta, itemId);
  const ispe = itemSpatialExtent(item) ?? malformed('item has no ispe');
  assertPhotoPixels(ispe); // a tiny `clap` must not hide a huge coded image (prd 3.26.1)
  const plan = heifTransformPlan(item.properties, ispe.widthPx, ispe.heightPx);
  const rotationDeg =
    item.properties.reduce((s, p) => (p.type === 'irot' ? s + p.ccwDeg : s), 0) % 360;
  return { widthPx: plan.widthPx, heightPx: plan.heightPx, rotationDeg };
}

/**
 * Size of the primary HEIF image after its transforms (prd 2.2).
 *
 * @throws AppError `E_DECODE_FAILED` when the boxes are malformed or the size is missing
 */
export async function readHeifSize(file: Blob, prefix?: DataView): Promise<HeifSize> {
  return heifDisplaySize(await readHeifMeta(file, prefix));
}
