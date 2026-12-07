/**
 * Subject kind of a photo, its cover/MMR penalty factor and the per-kind slide quotas of
 * carousels (prd 3.15.3). Pure: works on features and plain candidate data only.
 */
import { type ItemFeatures, SUBJECT_LABELS, type SubjectLabel } from '../types/features';

/** Subject kind of a photo: one of the subject labels (prd 3.15.3). */
export type SubjectKind = SubjectLabel;

/** A face whose box covers at least this fraction of the frame (w·h) makes the photo `people`. */
export const PEOPLE_MIN_FACE_AREA = 0.01; // prd 3.15.3
/** `subject.people` at or above this probability makes the photo `people`. */
export const PEOPLE_MIN_SUBJECT = 0.35; // prd 3.15.3

/** Cover/quality penalty factor per subject kind (prd 3.15.3); unlisted kinds would be 1. */
export const KIND_FACTOR: Readonly<Record<SubjectKind, number>> = {
  people: 1,
  landscape: 1,
  city: 1,
  food: 0.75, // prd 3.15.3
  interior: 0.8, // prd 3.15.3
  utility: 0.6, // prd 3.15.3
  nightlife: 1,
  animal: 1,
};

/** Max slides per kind; kinds without an entry are unlimited. */
export type KindCaps = Partial<Readonly<Record<SubjectKind, number>>>;

/** Summary caps: at most 1 food, 1 utility, 1 interior slide (prd 3.15.3). */
export const SUMMARY_KIND_CAPS: KindCaps = { food: 1, utility: 1, interior: 1 }; // prd 3.15.3
/** Chapter carousels: at most `ceil(N / 4)` food slides (prd 3.15.3). */
export const CHAPTER_FOOD_CAP_DIVISOR = 4; // prd 3.15.3
/** Chapter carousels: at most 1 utility slide (prd 3.15.3). */
export const CHAPTER_UTILITY_CAP = 1; // prd 3.15.3

/** The summary people minimum applies when the pool has at least this many `people` candidates. */
export const SUMMARY_PEOPLE_MIN_POOL = 3; // prd 3.15.3
/** Summary people minimum: `min(SUMMARY_PEOPLE_MIN, floor(N / SUMMARY_PEOPLE_MIN_DIVISOR))`. */
export const SUMMARY_PEOPLE_MIN = 3; // prd 3.15.3
/** Divisor of N in the summary people minimum. */
export const SUMMARY_PEOPLE_MIN_DIVISOR = 3; // prd 3.15.3
/** A chapter carousel needs at least this many `people` candidates for its people minimum. */
export const CHAPTER_PEOPLE_MIN_POOL = 2; // prd 3.15.3
/** Chapter carousel people minimum. */
export const CHAPTER_PEOPLE_MIN = 2; // prd 3.15.3

/** Anything that carries a subject kind (carousel candidates). */
export type Kinded = { readonly kind: SubjectKind | null };

function hasPeopleFace(faces: ItemFeatures['faces']): boolean {
  if (faces === null || faces.count <= 0) return false;
  return faces.boxes.some((b) => b.w * b.h >= PEOPLE_MIN_FACE_AREA);
}

/**
 * Subject kind of a photo (prd 3.15.3): `people` when a detected face box covers ≥ 1 % of the
 * frame or `subject.people ≥ 0.35`; otherwise the argmax label of `subject` (ties → the first
 * label in {@link SUBJECT_LABELS} order); `null` without `subject` and without such a face.
 */
export function subjectKind(
  features: Pick<ItemFeatures, 'faces' | 'subject'> | null,
): SubjectKind | null {
  if (features === null) return null;
  if (hasPeopleFace(features.faces)) return 'people';
  const s = features.subject;
  if (s === null) return null;
  if (s.people >= PEOPLE_MIN_SUBJECT) return 'people';
  let best: SubjectKind = SUBJECT_LABELS[0];
  for (const label of SUBJECT_LABELS) if (s[label] > s[best]) best = label;
  return best;
}

/** Penalty factor of a kind (prd 3.15.3): {@link KIND_FACTOR}; `null` kind → 1. */
export function kindFactor(kind: SubjectKind | null): number {
  return kind === null ? 1 : KIND_FACTOR[kind];
}

/** Chapter carousel caps for `n` slides (prd 3.15.3): food `ceil(n / 4)`, utility 1. */
export function chapterKindCaps(n: number): KindCaps {
  return { food: Math.ceil(n / CHAPTER_FOOD_CAP_DIVISOR), utility: CHAPTER_UTILITY_CAP };
}

/** Whether one more slide of `kind` fits `caps` given the already `picked` slides (prd 3.15.3). */
export function fitsKindCaps(
  kind: SubjectKind | null,
  picked: ReadonlyArray<Kinded>,
  caps: KindCaps,
): boolean {
  if (kind === null) return true;
  const cap = caps[kind];
  if (cap === undefined) return true;
  let count = 0;
  for (const p of picked) if (p.kind === kind) count += 1;
  return count < cap;
}

/** A selection filter: may `c` join the already `picked` slides? */
export type CanTake<T> = (c: T, picked: ReadonlyArray<T>) => boolean;

/** {@link CanTake} that enforces kind caps (prd 3.15.3). */
export function kindCapFilter<T extends Kinded>(caps: KindCaps): CanTake<T> {
  return (c, picked) => fitsKindCaps(c.kind, picked, caps);
}

/** Conjunction of selection filters. */
export function allOf<T>(...filters: ReadonlyArray<CanTake<T>>): CanTake<T> {
  return (c, picked) => filters.every((f) => f(c, picked));
}
