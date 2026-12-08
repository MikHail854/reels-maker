/**
 * Slide framing (prd 3.8.1–3.8.5): picks `crop` or `fit` for a 4:5 slide and the normalized crop
 * rectangle, using the face boxes of tier 2 when available.
 */
import type { Faces } from '../types/features';
import { FULL_FRAME, type Rect } from '../types/geometry';
import type { PhotoItem } from '../types/media';
import type { Slide, SlideMode } from '../types/plan';
import { photoEnhance } from './enhance';

/** Output aspect w/h of a slide (4:5). */
export const SLIDE_ASPECT = 4 / 5; // prd 3.8.1
/** Sources at least this wide (w/h) are wide/panorama: `fit` unless the faces fit a crop. */
export const WIDE_MIN_ASPECT = 1.5; // prd 3.8.4
/** Without faces, a tall source's crop window is centered this far from the top (fraction of h). */
export const TALL_FOCUS_Y = 0.4; // prd 3.8.2
/**
 * Margin added around the faces' union box on every side, as a fraction of the box size
 * (prd 3.8.3–3.8.4 "+10% margin"); the expanded box is clamped to the frame.
 */
export const FACE_MARGIN = 0.1; // prd 3.8.3

/** Framing decision of one slide: mode and normalized crop (`fit` → full frame). */
export type Framing = { readonly mode: SlideMode; readonly crop: Rect };

/** Source fields framing needs (a `PhotoItem` fits). */
export type FramingSource = {
  /** Width in px after orientation. */
  readonly width: number;
  /** Height in px after orientation. */
  readonly height: number;
  readonly faces: Faces | null;
};

const EPSILON = 1e-9;

function clamp(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value));
}

/** Union of all face boxes (normalized), or `null` without faces (none found / not analyzed). */
export function facesUnion(faces: Faces | null): Rect | null {
  if (faces === null || faces.boxes.length === 0) return null;
  let x0 = 1;
  let y0 = 1;
  let x1 = 0;
  let y1 = 0;
  for (const b of faces.boxes) {
    x0 = Math.min(x0, b.x);
    y0 = Math.min(y0, b.y);
    x1 = Math.max(x1, b.x + b.w);
    y1 = Math.max(y1, b.y + b.h);
  }
  return { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) };
}

/** `box` grown by {@link FACE_MARGIN} of its size on every side, clamped to the frame. */
function withMargin(box: Rect): Rect {
  const x0 = clamp(box.x - FACE_MARGIN * box.w, 0, 1);
  const y0 = clamp(box.y - FACE_MARGIN * box.h, 0, 1);
  const x1 = clamp(box.x + box.w + FACE_MARGIN * box.w, 0, 1);
  const y1 = clamp(box.y + box.h + FACE_MARGIN * box.h, 0, 1);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** Full-width window of a tall source centered on `centerY`, clamped (prd 3.8.2). */
function tallCrop(aspect: number, centerY: number): Rect {
  const h = Math.min(1, aspect / SLIDE_ASPECT);
  return { x: 0, y: clamp(centerY - h / 2, 0, 1 - h), w: 1, h };
}

/** Full-height window of a wider source centered on `centerX`, clamped (prd 3.8.3). */
function wideCrop(aspect: number, centerX: number): Rect {
  const w = Math.min(1, SLIDE_ASPECT / aspect);
  return { x: clamp(centerX - w / 2, 0, 1 - w), y: 0, w, h: 1 };
}

/** True when the margin-expanded faces box lies horizontally inside the crop window. */
function facesFit(window: Rect, union: Rect): boolean {
  const box = withMargin(union);
  return box.x >= window.x - EPSILON && box.x + box.w <= window.x + window.w + EPSILON;
}

/**
 * Crop window of a slide whatever the aspect (also used for a user-forced `crop`, prd 3.11.2):
 * tall → full width around the faces (or 0.4·h from the top); otherwise full height around the
 * faces (or the image center); always clamped to the frame.
 */
export function cropWindow(source: FramingSource): Rect {
  const aspect = source.width / source.height;
  const union = facesUnion(source.faces);
  if (aspect <= SLIDE_ASPECT) {
    return tallCrop(aspect, union === null ? TALL_FOCUS_Y : union.y + union.h / 2);
  }
  return wideCrop(aspect, union === null ? 0.5 : union.x + union.w / 2);
}

/**
 * Automatic framing of a slide (prd 3.8.1–3.8.5), source aspect `a = width / height`:
 * - `a ≤ 0.8`: `crop`, full width, centered on the faces' union (or 0.4·h from the top);
 * - `0.8 < a < 1.5`: `crop`, full height, centered on the faces' union (or the center); `fit` when
 *   the faces' union box +10% margin does not fit the window;
 * - `a ≥ 1.5`: `fit`, unless the faces' union box +10% margin fits a crop window centered on the
 *   faces → `crop` there.
 * `fit` always carries the full frame (prd 3.8.5). Faces `null` (not analyzed / model failed) or
 * none found → framing without faces. Degenerate dimensions (0 / non-finite aspect) → `fit`.
 */
export function frameSlide(source: FramingSource): Framing {
  const aspect = source.width / source.height;
  if (!(aspect > 0 && Number.isFinite(aspect))) return { mode: 'fit', crop: FULL_FRAME };
  const window = cropWindow(source);
  if (aspect <= SLIDE_ASPECT) return { mode: 'crop', crop: window };
  const union = facesUnion(source.faces);
  if (aspect < WIDE_MIN_ASPECT) {
    return union === null || facesFit(window, union)
      ? { mode: 'crop', crop: window }
      : { mode: 'fit', crop: FULL_FRAME };
  }
  return union !== null && facesFit(window, union)
    ? { mode: 'crop', crop: window }
    : { mode: 'fit', crop: FULL_FRAME };
}

/**
 * Framing with a forced mode (user override, prd 3.11.2): `fit` = full frame, `crop` = the crop
 * window of {@link cropWindow}. Degenerate dimensions (0 / non-finite aspect) always give `fit`.
 */
export function frameSlideAs(source: FramingSource, mode: SlideMode): Framing {
  const aspect = source.width / source.height;
  if (mode === 'fit' || !(aspect > 0 && Number.isFinite(aspect))) {
    return { mode: 'fit', crop: FULL_FRAME };
  }
  return { mode, crop: cropWindow(source) };
}

/**
 * Builds the slide of a photo (prd 3.8): automatic framing (or the forced `mode`) and its
 * per-photo enhance estimate (prd 3.20.3). Carousel harmonization and the user's on/off/strength
 * (prd 3.20.4–3.20.5) are applied per carousel by `enhanceSlides`: this color is a
 * pre-harmonization placeholder that `buildPlan` / `applyOverrides` recolor.
 */
export function buildSlide(photo: PhotoItem, mode?: SlideMode): Slide {
  const source: FramingSource = {
    width: photo.width,
    height: photo.height,
    faces: photo.features?.faces ?? null,
  };
  const framing = mode === undefined ? frameSlide(source) : frameSlideAs(source, mode);
  return { itemId: photo.id, ...framing, color: photoEnhance(photo) };
}
