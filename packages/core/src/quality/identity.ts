/**
 * Trip members vs strangers (prd 3.16.3): single-link clustering of the face identity embeddings
 * of the kept photos, the trip-member threshold and the per-photo member/stranger face areas.
 * Pure; the clustering result is memoised on its input (see {@link analyzeIdentities}).
 */
import { FACE_IDENTITY_DIM, type Faces } from '../types/features';

/**
 * Two faces are the same person when the cosine of their identity embeddings is at least this
 * (single-link). Initial value; calibrated on trip A (prd 3.16.3). Exported for calibration.
 */
export const FACE_SAME_PERSON_COSINE = 0.45; // prd 3.16.3
/** A cluster is a trip member when it appears in at least this many distinct photos … */
export const MEMBER_MIN_PHOTOS = 3; // prd 3.16.3
/** … and in at least this fraction of the photos with faces (prd 3.16.3). */
export const MEMBER_MIN_PHOTO_FRACTION = 0.03; // prd 3.16.3

/** Cluster of one face; `cluster = null` for a face without an identity embedding. */
export type FaceIdentity = {
  /** Cluster id (0-based, numbered by first appearance in photo order), `null` without identity. */
  readonly cluster: number | null;
  /** The face belongs to a trip-member cluster. */
  readonly member: boolean;
};

/** Identity view of one photo (prd 3.16.3). */
export type PhotoIdentity = {
  /** One entry per face, aligned with `Faces.boxes`. */
  readonly faces: ReadonlyArray<FaceIdentity>;
  /** Largest member face area (box `w·h`, fraction of the frame 0..1), `null` without one. */
  readonly memberFace: number | null;
  /** Largest non-member face area among faces with identities (0..1), `null` without one. */
  readonly strangerFace: number | null;
  /** Largest face area without identity (`identities[i] === null`, 0..1), `null` without one. */
  readonly unknownFace: number | null;
  /** At least one face of the photo has an identity embedding. */
  readonly hasIdentities: boolean;
  /** The trip has at least one member cluster (faceless-people rule, prd 3.16.3). */
  readonly tripHasMembers: boolean;
};

/** Input of {@link analyzeIdentities}: one analysed photo. */
export type IdentityPhoto = { readonly id: string; readonly faces: Faces | null };

/** Clustering result over the kept photos of a trip (prd 3.16.3). */
export type TripIdentities = {
  /** Per kept photo id of the input (excluded photos have no entry). */
  readonly byId: ReadonlyMap<string, PhotoIdentity>;
  readonly clusterCount: number;
  /** Kept photos with at least one identity embedding (the `photosWithFaces` of prd 3.16.3). */
  readonly photosWithFaces: number;
  /** Distinct photos a cluster needs to be a trip member. */
  readonly memberMinPhotos: number;
};

/**
 * Distinct photos a cluster needs to be a trip member (prd 3.16.3):
 * `max(3, ceil(0.03 · photosWithFaces))`.
 */
export function memberMinPhotos(photosWithFaces: number): number {
  return Math.max(MEMBER_MIN_PHOTOS, Math.ceil(MEMBER_MIN_PHOTO_FRACTION * photosWithFaces));
}

function find(parent: Int32Array, i: number): number {
  let x = i;
  while (parent[x] !== x) {
    const up = parent[parent[x] ?? x] ?? x;
    parent[x] = up; // path halving
    x = up;
  }
  return x;
}

/** Dot product of rows `oi` and `oj` (offsets) of `v`, 4-way unrolled (`dim % 4` tail handled). */
function rowDot(v: Float32Array, oi: number, oj: number, dim: number): number {
  // collectRows packs complete, fixed-width rows. Keep the four sums in their original order.
  let s0 = 0;
  let s1 = 0;
  let s2 = 0;
  let s3 = 0;
  let k = 0;
  for (; k + 3 < dim; k += 4) {
    s0 += v[oi + k]! * v[oj + k]!;
    s1 += v[oi + k + 1]! * v[oj + k + 1]!;
    s2 += v[oi + k + 2]! * v[oj + k + 2]!;
    s3 += v[oi + k + 3]! * v[oj + k + 3]!;
  }
  for (; k < dim; k++) s0 += v[oi + k]! * v[oj + k]!;
  return s0 + s1 + s2 + s3;
}

/**
 * Single-link union of the given `rows` (indices into `vectors`) into `parent` (indexed by row):
 * rows join when their dot product is ≥ `threshold`; pairs already in one component are skipped
 * without a dot product (early-out).
 */
function linkRows(
  vectors: Float32Array,
  dim: number,
  rows: ReadonlyArray<number>,
  threshold: number,
  parent: Int32Array,
): void {
  for (let a = 0; a < rows.length; a++) {
    const i = rows[a] ?? 0;
    const oi = i * dim;
    const ri = find(parent, i);
    for (let b = a + 1; b < rows.length; b++) {
      const j = rows[b] ?? 0;
      const rj = find(parent, j);
      if (rj === ri) continue;
      if (rowDot(vectors, oi, j * dim, dim) >= threshold) parent[rj] = ri; // ri stays the root
    }
  }
}

/** Component id per entry of `rows`, numbered by first appearance in `rows` order. */
function componentIds(parent: Int32Array, rows: ReadonlyArray<number>): Int32Array {
  const ids = new Int32Array(rows.length);
  const idOfRoot = new Map<number, number>();
  rows.forEach((row, i) => {
    const root = find(parent, row);
    let id = idOfRoot.get(root);
    if (id === undefined) {
      id = idOfRoot.size;
      idOfRoot.set(root, id);
    }
    ids[i] = id;
  });
  return ids;
}

function identityParent(n: number): Int32Array {
  return Int32Array.from({ length: n }, (_, i) => i);
}

/**
 * Single-link clustering (prd 3.16.3): rows `i`, `j` join when `vectors_i · vectors_j ≥
 * threshold` (cosine for L2-normalised rows); transitive. Pairs already in one component are
 * skipped without a dot product. Cluster ids are numbered by first appearance in row order.
 * Vectors are float32 (as the identity model outputs them, so stored values are exact).
 *
 * @param vectors `n × dim` row-major matrix of L2-normalised vectors
 * @param n number of rows
 * @param dim vector dimension
 * @param threshold minimum cosine of a link
 * @returns cluster id per row, `0..clusterCount − 1`
 */
export function clusterVectors(
  vectors: Float32Array,
  n: number,
  dim: number,
  threshold: number,
): Int32Array {
  const parent = identityParent(n);
  const rows = Array.from({ length: n }, (_, i) => i);
  linkRows(vectors, dim, rows, threshold, parent);
  return componentIds(parent, rows);
}

/** Face rows with identities: the matrix and, per row, its photo index and face index. */
type FaceRows = {
  readonly vectors: Float32Array;
  readonly n: number;
  readonly dim: number;
  readonly photoOf: Int32Array;
  readonly faceOf: Int32Array;
};

function collectRows(photos: ReadonlyArray<IdentityPhoto>): FaceRows {
  const refs: { photo: number; face: number; v: ReadonlyArray<number> }[] = [];
  photos.forEach((p, photo) => {
    p.faces?.identities.forEach((v, face) => {
      if (v !== null && v.length === FACE_IDENTITY_DIM) refs.push({ photo, face, v });
    });
  });
  const dim = FACE_IDENTITY_DIM;
  const vectors = new Float32Array(refs.length * dim);
  refs.forEach((r, i) => vectors.set(r.v, i * dim));
  return {
    vectors,
    n: refs.length,
    dim,
    photoOf: Int32Array.from(refs, (r) => r.photo),
    faceOf: Int32Array.from(refs, (r) => r.face),
  };
}

/** Clustering of every analysed face (stage 1): the rows and the component id per row. */
type FullClustering = { readonly rows: FaceRows; readonly component: Int32Array };

/**
 * Kept-photo clusters (stage 2): single-link over the kept rows only. Every link lies inside one
 * component of the full clustering, so only pairs within a full component are compared — exact,
 * and cheap because strangers are mostly singletons and member components collapse at once.
 *
 * @returns kept row indices (row order) and their cluster ids (first appearance order)
 */
function keptClusters(
  full: FullClustering,
  isKept: (photo: number) => boolean,
  threshold: number,
): { readonly rows: number[]; readonly clusters: Int32Array } {
  const { rows: faceRows, component } = full;
  const rows: number[] = [];
  const groups = new Map<number, number[]>();
  for (let i = 0; i < faceRows.n; i++) {
    if (!isKept(faceRows.photoOf[i] ?? 0)) continue;
    rows.push(i);
    const c = component[i] ?? 0;
    const group = groups.get(c);
    if (group === undefined) groups.set(c, [i]);
    else group.push(i);
  }
  const parent = identityParent(faceRows.n);
  for (const group of groups.values()) {
    if (group.length > 1) linkRows(faceRows.vectors, faceRows.dim, group, threshold, parent);
  }
  return { rows, clusters: componentIds(parent, rows) };
}

/** Distinct photos per cluster; `rows` are in row order, so a photo's rows are consecutive. */
function photosPerCluster(photoOfRow: ReadonlyArray<number>, clusters: Int32Array): Int32Array {
  const clusterCount = clusters.reduce((m, c) => Math.max(m, c + 1), 0);
  const counts = new Int32Array(clusterCount);
  const lastPhoto = new Int32Array(clusterCount).fill(-1);
  photoOfRow.forEach((photo, i) => {
    const c = clusters[i] ?? 0;
    if (lastPhoto[c] === photo) return;
    lastPhoto[c] = photo;
    counts[c] = (counts[c] ?? 0) + 1;
  });
  return counts;
}

function photoIdentity(
  faces: Faces | null,
  perFace: ReadonlyArray<FaceIdentity>,
  tripHasMembers: boolean,
): PhotoIdentity {
  let memberFace: number | null = null;
  let strangerFace: number | null = null;
  let unknownFace: number | null = null;
  perFace.forEach((f, i) => {
    const box = faces?.boxes[i];
    if (box === undefined) return;
    const area = box.w * box.h;
    if (f.cluster === null) unknownFace = Math.max(unknownFace ?? 0, area);
    else if (f.member) memberFace = Math.max(memberFace ?? 0, area);
    else strangerFace = Math.max(strangerFace ?? 0, area);
  });
  const hasIdentities = perFace.some((f) => f.cluster !== null);
  return { faces: perFace, memberFace, strangerFace, unknownFace, hasIdentities, tripHasMembers };
}

function computeIdentities(
  photos: ReadonlyArray<IdentityPhoto>,
  full: FullClustering,
  excludedIds: ReadonlySet<string>,
  threshold: number,
): TripIdentities {
  const isKept = (photo: number) => !excludedIds.has(photos[photo]?.id ?? '');
  const { rows, clusters } = keptClusters(full, isKept, threshold);
  const photoOfRow = rows.map((r) => full.rows.photoOf[r] ?? 0);
  const photosWithFaces = new Set(photoOfRow).size;
  const minPhotos = memberMinPhotos(photosWithFaces);
  const counts = photosPerCluster(photoOfRow, clusters);
  const perPhoto = photos.map((p) =>
    Array.from({ length: p.faces?.boxes.length ?? 0 }, (): FaceIdentity => ({
      cluster: null,
      member: false,
    })),
  );
  rows.forEach((r, i) => {
    const c = clusters[i] ?? 0;
    const list = perPhoto[photoOfRow[i] ?? 0];
    const face = full.rows.faceOf[r] ?? 0;
    if (list !== undefined && face < list.length) {
      list[face] = { cluster: c, member: (counts[c] ?? 0) >= minPhotos };
    }
  });
  const tripHasMembers = counts.some((c) => c >= minPhotos);
  const byId = new Map(
    photos.flatMap((p, i) =>
      isKept(i) ? [[p.id, photoIdentity(p.faces, perPhoto[i] ?? [], tripHasMembers)] as const] : [],
    ),
  );
  return { byId, clusterCount: counts.length, photosWithFaces, memberMinPhotos: minPhotos };
}

/**
 * Single-entry memo of the full clustering: the last input (by reference) and its result. It
 * retains the last trip's identity vectors (as a Float32Array) and references to its photo ids and
 * `Faces` objects (with their boxes and identity arrays) until the next trip or
 * {@link resetIdentityMemo}.
 */
let memo: {
  readonly ids: ReadonlyArray<string>;
  readonly faces: ReadonlyArray<Faces | null>;
  readonly threshold: number;
  readonly full: FullClustering;
} | null = null;

function fullClustering(photos: ReadonlyArray<IdentityPhoto>, threshold: number): FullClustering {
  const m = memo;
  if (
    m !== null &&
    m.threshold === threshold &&
    m.ids.length === photos.length &&
    photos.every((p, i) => m.ids[i] === p.id && m.faces[i] === p.faces)
  ) {
    return m.full;
  }
  const rows = collectRows(photos);
  const component = clusterVectors(rows.vectors, rows.n, rows.dim, threshold);
  memo = {
    ids: photos.map((p) => p.id),
    faces: photos.map((p) => p.faces),
    threshold,
    full: { rows, component },
  };
  return memo.full;
}

/**
 * Drops the memoised clustering of {@link analyzeIdentities} (and the identity vectors it
 * retains). Call it when the session is cleared (new trip, reset, cancel); tests call it to stay
 * independent of call order.
 */
export function resetIdentityMemo(): void {
  memo = null;
}

/**
 * Trip members and strangers of the kept photos (prd 3.16.3): single-link clustering of every
 * face identity embedding of the kept photos (`photos` minus `excludedIds`) at `cosine ≥
 * threshold`; a cluster seen in ≥ `max(3, ceil(0.03 · photosWithFaces))` distinct photos is a
 * trip member (`photosWithFaces` = kept photos with at least one identity). Per kept photo:
 * `memberFace` = largest member face area, `strangerFace` = largest non-member face area among
 * faces with identities, `unknownFace` = largest face with a `null` identity (neither member nor
 * stranger), `tripHasMembers` = some cluster is a member. Cluster ids are stable:
 * numbered by first appearance in `photos` order.
 *
 * Performance (prd §5): the expensive all-pairs clustering runs over every photo of `photos` and
 * is memoised on them (ids and `Faces` object references in order, plus `threshold`), so plan
 * rebuilds over the same cached features — settings, carousel edits, and also overrides that
 * change the kept set — only re-link the kept faces inside each full cluster (exact: a link never
 * crosses full clusters). The result is a pure function of the input. The memo retains the last
 * trip (its identity vectors and references to its `Faces` objects) until
 * {@link resetIdentityMemo} or another input.
 *
 * @param photos analysed photos in item order (kept and excluded)
 * @param excludedIds ids of excluded photos: not clustered, no entry in `byId`
 * @param threshold same-person cosine, default {@link FACE_SAME_PERSON_COSINE}
 */
export function analyzeIdentities(
  photos: ReadonlyArray<IdentityPhoto>,
  excludedIds: ReadonlySet<string> = new Set(),
  threshold: number = FACE_SAME_PERSON_COSINE,
): TripIdentities {
  return computeIdentities(photos, fullClustering(photos, threshold), excludedIds, threshold);
}
