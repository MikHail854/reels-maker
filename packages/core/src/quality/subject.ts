/**
 * Subject kind of a photo, its cover/MMR penalty factor and the per-kind slide quotas of
 * carousels (prd 3.15.3). Pure: works on features and plain candidate data only.
 */
import {
  type ItemFeatures,
  SUBJECT_LABELS,
  type SubjectLabel,
  type SubjectScores,
} from '../types/features';
import type { PhotoIdentity } from './identity';

/**
 * Subject kind of a photo: one of the subject labels (prd 3.15.3) or `stranger` — the largest
 * face is not a trip member (prd 3.16.3); `stranger` photos are never carousel candidates.
 */
export type SubjectKind = SubjectLabel | 'stranger';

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
  // Not a carousel candidate (prd 3.16.3), so this only orders alternates and debug covers:
  // ranked below `utility` so stranger shots sink in the summary alternates.
  stranger: 0.5,
};

/** A stranger face of at least this fraction of the largest member face area … */
export const STRANGER_BESIDE_MEMBER_RATIO = 0.5; // prd 3.16.3
/** … multiplies the photo's kind factor by this (prd 3.16.3). */
export const STRANGER_BESIDE_MEMBER_FACTOR = 0.7; // prd 3.16.3
/** Kind factor multiplier of faceless people, see {@link isFacelessPeople} (prd 3.16.3). */
export const FACELESS_PEOPLE_FACTOR = 0.7; // prd 3.16.3

/** Max slides per kind; kinds without an entry are unlimited. */
export type KindCaps = Partial<Readonly<Record<SubjectKind, number>>>;

/** Summary caps: at most 1 food, 1 utility, 1 interior, 1 animal slide (prd 3.15.3). */
export const SUMMARY_KIND_CAPS: KindCaps = { food: 1, utility: 1, interior: 1, animal: 1 }; // prd 3.15.3 (animal: owner 2026-12-07)
/** Chapter carousels: at most `ceil(N / 4)` food slides (prd 3.15.3). */
export const CHAPTER_FOOD_CAP_DIVISOR = 4; // prd 3.15.3
/** Chapter carousels: at most 1 utility slide (prd 3.15.3). */
export const CHAPTER_UTILITY_CAP = 1; // prd 3.15.3

/** The summary people minimum applies when the pool has at least this many `people` candidates. */
export const SUMMARY_PEOPLE_MIN_POOL = 3; // prd 3.15.3
/** Summary people minimum: `min(SUMMARY_PEOPLE_MIN, ceil(N / SUMMARY_PEOPLE_MIN_DIVISOR))`. */
export const SUMMARY_PEOPLE_MIN = 4; // prd 3.15.3, owner decision 2026-12-07 (was 3)
/** Divisor of N in the summary people minimum (rounded up since 2026-12-07). */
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

/** Area at least {@link PEOPLE_MIN_FACE_AREA}; `null` (no such face) never is. */
function isLargeFace(area: number | null): boolean {
  return area !== null && area >= PEOPLE_MIN_FACE_AREA;
}

/**
 * Face part of the kind with identities (prd 3.16.3): `people` for a member face ≥ 1 %;
 * `people` for an unidentified face ≥ 1 % at least as large as the largest stranger face (prd
 * 3.15.3 rule; ties → `people`); `stranger` for a larger stranger face ≥ 1 % in a trip with
 * members; in a trip without members a stranger face ≥ 1 % counts like an unidentified face
 * (`people`, "no members → no strangers"); else `null` (subject decides).
 */
function faceKind(identity: PhotoIdentity): 'people' | 'stranger' | null {
  const { memberFace, strangerFace, unknownFace, tripHasMembers } = identity;
  if (isLargeFace(memberFace)) return 'people';
  if (isLargeFace(unknownFace) && (unknownFace ?? 0) >= (strangerFace ?? 0)) return 'people';
  if (isLargeFace(strangerFace)) return tripHasMembers ? 'stranger' : 'people'; // prd 3.16.3
  return null;
}

/** Argmax subject label (ties → {@link SUBJECT_LABELS} order), optionally without `people`. */
function argmaxLabel(s: SubjectScores, withoutPeople = false): SubjectLabel {
  const labels = withoutPeople ? SUBJECT_LABELS.filter((l) => l !== 'people') : SUBJECT_LABELS;
  let best: SubjectLabel = labels[0] ?? 'landscape';
  for (const label of labels) if (s[label] > s[best]) best = label;
  return best;
}

/**
 * Faceless people (prd 3.16.3, owner decisions 2026-12-07): in a trip with ≥ 1 member cluster, a
 * photo whose subject says people (`subject.people ≥ 0.35`, or `people` is the argmax label below
 * that) but with no member face of any size and no face deciding the kind
 * (no stranger face ≥ 1 % and no unidentified face ≥ 1 %) — typically strangers from behind or far
 * away. Such a photo is not `people` and its kind factor is × 0.7. `false` without `identity`.
 */
export function isFacelessPeople(
  features: Pick<ItemFeatures, 'faces' | 'subject'> | null,
  identity: PhotoIdentity | null,
): boolean {
  if (features === null || identity === null || !identity.tripHasMembers) return false;
  const s = features.subject;
  if (s === null) return false;
  if (s.people < PEOPLE_MIN_SUBJECT && argmaxLabel(s) !== 'people') return false;
  return identity.memberFace === null && faceKind(identity) === null;
}

/**
 * Subject kind of a photo (prd 3.15.3, prd 3.16.3).
 *
 * With the photo's identity view (`identity` from `analyzeIdentities`, prd 3.16.3): `people` when
 * a member face covers ≥ 1 % of the frame; `people` when an unidentified face covers ≥ 1 % and is
 * at least as large as every stranger face (the prd 3.15.3 face rule, so an unaligned face never
 * makes a `stranger`); `stranger` when a larger stranger face covers ≥ 1 % in a trip with members
 * (without members such a face counts like an unidentified one → `people`); otherwise by `subject`:
 * `subject.people ≥ 0.35` → `people`, except faceless people ({@link isFacelessPeople}) → the
 * argmax of the other labels; else the argmax label, where faceless people with `people` as the
 * argmax also takes the argmax of the other labels. A photo without any identity in a trip
 * without members thus follows prd 3.15.3 unchanged.
 *
 * Without `identity` (excluded photos, callers without clustering) the prd 3.15.3 rule applies:
 * `people` when a face box covers ≥ 1 % of the frame or `subject.people ≥ 0.35`; otherwise the
 * argmax label of `subject`.
 *
 * Ties of the argmax → the first label in {@link SUBJECT_LABELS} order; `null` without `subject`
 * and without a deciding face.
 *
 * @param identity the photo's trip-member view, `null` when unknown
 */
export function subjectKind(
  features: Pick<ItemFeatures, 'faces' | 'subject'> | null,
  identity: PhotoIdentity | null = null,
): SubjectKind | null {
  if (features === null) return null;
  if (identity !== null) {
    const byFace = faceKind(identity); // prd 3.16.3
    if (byFace !== null) return byFace;
  } else if (hasPeopleFace(features.faces)) return 'people'; // prd 3.15.3
  const s = features.subject;
  if (s === null) return null;
  if (isFacelessPeople(features, identity)) return argmaxLabel(s, true); // prd 3.16.3
  return s.people >= PEOPLE_MIN_SUBJECT ? 'people' : argmaxLabel(s);
}

/**
 * Penalty factor of a photo (prd 3.15.3, prd 3.16.3): {@link KIND_FACTOR} of `kind` (`null` → 1),
 * times 0.7 for faceless people, or times 0.7 when the photo has a member face and a stranger face
 * of at least 50 % of the largest member face area (the two cannot both hold: faceless people has
 * no member face). Never applied to `stranger`, which is no carousel candidate.
 *
 * @param identity the photo's trip-member view, `null` when unknown (no extra factor)
 * @param facelessPeople {@link isFacelessPeople} of the photo
 */
export function kindFactor(
  kind: SubjectKind | null,
  identity: PhotoIdentity | null = null,
  facelessPeople = false,
): number {
  const base = kind === null ? 1 : KIND_FACTOR[kind];
  if (kind === 'stranger') return base;
  if (facelessPeople) return base * FACELESS_PEOPLE_FACTOR; // prd 3.16.3
  if (identity === null) return base;
  const { memberFace, strangerFace } = identity;
  if (memberFace === null || strangerFace === null) return base;
  return strangerFace >= STRANGER_BESIDE_MEMBER_RATIO * memberFace
    ? base * STRANGER_BESIDE_MEMBER_FACTOR // prd 3.16.3
    : base;
}

/** Kind, factor and the faceless-people flag of one photo (prd 3.15.3, prd 3.16.3). */
export type PhotoKind = {
  readonly kind: SubjectKind | null;
  readonly factor: number;
  readonly facelessPeople: boolean;
};

/** {@link subjectKind}, {@link kindFactor} and {@link isFacelessPeople} of one photo together. */
export function photoKind(
  features: Pick<ItemFeatures, 'faces' | 'subject'> | null,
  identity: PhotoIdentity | null,
): PhotoKind {
  const kind = subjectKind(features, identity);
  const facelessPeople = isFacelessPeople(features, identity);
  return { kind, factor: kindFactor(kind, identity, facelessPeople), facelessPeople };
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
