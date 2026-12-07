import type { PhotoItem } from '../types/media';
import type { ExcludeReason } from '../types/plan';

/** Rule 3 `accidental`: exposure strictly below this … */
export const ACCIDENTAL_MAX_EXPOSURE = 0.1; // prd 3.3.3
/** … and colorfulness strictly below this. */
export const ACCIDENTAL_MAX_COLORFULNESS = 0.05; // prd 3.3.3
/** Rule 4 `dark`: exposure strictly below this. */
export const DARK_MAX_EXPOSURE = 0.15; // prd 3.3.4
/** Rule 5 `blurry`: raw `sharpnessTileMax` strictly below this … */
export const BLUR_TILE_MAX_ABS = 500; // prd 3.15.2 (calibrated: planning.md "T26 blur calibration")
/** … and `subjectSharpNorm` strictly below this (no sharp region anywhere) … */
export const BLUR_TILE_MAX_REL = 0.05; // prd 3.15.2
/** … unless a face box covers at least this fraction of the frame. */
export const BLURRY_FACE_EXEMPT_MIN_AREA = 0.05; // prd 3.3.5
/** Check 6: `zeroShot.document` at or above this marks a kept photo as a document suspect. */
export const DOCUMENT_SUSPECT_MIN_SCORE = 0.6; // prd 3.3.6

/** Junk reason decided from tier-1 data only (prd 3.3.1). */
export type Tier1JunkReason = Extract<ExcludeReason, 'screenshot'>;
/** Junk reason decided after tier 2 (prd 3.3.3–5), in evaluation order. */
export type Tier2JunkReason = Extract<ExcludeReason, 'accidental' | 'dark' | 'blurry'>;
/** Any junk exclusion reason (a subset of `ExcludeReason`). */
export type JunkReason = Tier1JunkReason | Tier2JunkReason;
/**
 * Suspect reason: the photo stays kept but is not a carousel candidate (prd 3.3.6);
 * a confirmed suspect becomes `excluded` with the same reason (prd 2.3).
 */
export type SuspectReason = Extract<ExcludeReason, 'document'>;

/** Outcome of the full junk check of one photo (prd 3.3). */
export type JunkVerdict =
  | { readonly kind: 'excluded'; readonly reason: JunkReason }
  | { readonly kind: 'suspect'; readonly reason: SuspectReason }
  | { readonly kind: 'kept' };

/**
 * Rule 1 (prd 3.3.1, tier 1): a PNG without camera `Make` (`device === null`) is a screenshot.
 * No zero-shot term.
 */
export function tier1Junk(photo: PhotoItem): Tier1JunkReason | null {
  return photo.format === 'png' && photo.device === null ? 'screenshot' : null;
}

/**
 * Check 6 (prd 3.3.6, tier 1): `zeroShot.document ≥ 0.60` → suspect `document`.
 * Does not apply rules 1–5: callers must use it only for photos no rule excluded
 * (see {@link classifyJunk}). `zeroShot` `null` (embedding model failed, prd 3.2.6) → no suspect.
 */
export function tier1Suspect(photo: PhotoItem): SuspectReason | null {
  const document = photo.features?.zeroShot?.document;
  return document !== undefined && document >= DOCUMENT_SUSPECT_MIN_SCORE ? 'document' : null;
}

/** True when a face box (normalized, area = w·h) covers ≥ 5% of the frame (prd 3.3.5, 3.15.2). */
function hasLargeFace(photo: PhotoItem): boolean {
  const faces = photo.features?.faces;
  if (faces === null || faces === undefined) return false; // face model failed: no exemption
  return faces.boxes.some((b) => b.w * b.h >= BLURRY_FACE_EXEMPT_MIN_AREA);
}

/**
 * Rule 5 `blurry` (prd 3.15.2, replaces 3.3.5): no sharp region anywhere —
 * `sharpnessTileMax < 500` **and** `subjectSharpNorm < 0.05` — and no large face.
 * Either metric `null` → does not fire.
 */
function isBlurry(photo: PhotoItem, subjectSharpNormValue: number | null): boolean {
  const tileMax = photo.features?.sharpnessTileMax ?? null;
  if (tileMax === null || subjectSharpNormValue === null) return false;
  return (
    tileMax < BLUR_TILE_MAX_ABS && subjectSharpNormValue < BLUR_TILE_MAX_REL && !hasLargeFace(photo)
  );
}

/**
 * Rules 3–5 (prd 3.3.3–5, after tier 2) in PRD order: `accidental`, `dark`, `blurry`
 * (rule 5 per prd 3.15.2). A rule whose metric is `null` (tier 2 not run) does not fire:
 * `null` is not 0.
 *
 * @param subjectSharpNormValue `subjectSharpNorm` of the photo (0..1, prd 3.15.2) or `null`
 *   when unknown; the raw `sharpnessTileMax` is read from the photo's features
 */
export function tier2Junk(
  photo: PhotoItem,
  subjectSharpNormValue: number | null,
): Tier2JunkReason | null {
  const exposure = photo.features?.exposure ?? null;
  const colorfulness = photo.features?.colorfulness ?? null;
  if (
    exposure !== null &&
    colorfulness !== null &&
    exposure < ACCIDENTAL_MAX_EXPOSURE &&
    colorfulness < ACCIDENTAL_MAX_COLORFULNESS
  ) {
    return 'accidental';
  }
  if (exposure !== null && exposure < DARK_MAX_EXPOSURE) return 'dark';
  if (isBlurry(photo, subjectSharpNormValue)) return 'blurry';
  return null;
}

/**
 * Full junk check of a photo in PRD order 1 → 6, first match wins (prd 3.3).
 * Videos are never junk-checked. With tier-2 metrics still `null` only rules 1 and 6 can apply.
 *
 * @param subjectSharpNormValue `subjectSharpNorm` of the photo (0..1, prd 3.15.2) or `null`
 *   when unknown
 */
export function classifyJunk(photo: PhotoItem, subjectSharpNormValue: number | null): JunkVerdict {
  const reason = tier1Junk(photo) ?? tier2Junk(photo, subjectSharpNormValue);
  if (reason !== null) return { kind: 'excluded', reason };
  const suspect = tier1Suspect(photo);
  return suspect !== null ? { kind: 'suspect', reason: suspect } : { kind: 'kept' };
}
