/**
 * Product-owner labels, persisted in localStorage (this device only). Exported JSON uses salted
 * SHA-256 item ids: no file names, paths, GPS or timestamps leave the page.
 */
import type { DupTruth } from './dups';
import type { TrueLabel } from './junk';

const KEY = 'trip-pack-spike-ml-labels-v1';

export type LabelState = {
  /** item id → true duplicate cluster id */
  cluster: Record<string, string>;
  /** item ids the owner has looked at in the duplicate views */
  reviewed: Record<string, true>;
  /** item id → true junk class */
  junk: Record<string, TrueLabel>;
  /** ids labelled from the random NOT-flagged sample (stratified recall estimator; exported). */
  junkSampled: Record<string, true>;
  salt: string;
  next: number;
};

function fresh(): LabelState {
  const salt = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');
  return { cluster: {}, reviewed: {}, junk: {}, junkSampled: {}, salt, next: 1 };
}

export function loadLabels(): LabelState {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return fresh();
    const parsed: unknown = JSON.parse(raw);
    const s = parsed as Partial<LabelState>;
    if (typeof s.salt !== 'string') return fresh();
    return {
      cluster: s.cluster ?? {},
      reviewed: s.reviewed ?? {},
      junk: s.junk ?? {},
      junkSampled: s.junkSampled ?? {},
      salt: s.salt,
      next: s.next ?? 1,
    };
  } catch {
    return fresh();
  }
}

export function saveLabels(s: LabelState): void {
  localStorage.setItem(KEY, JSON.stringify(s));
}

function newCluster(s: LabelState): string {
  return `c${String(s.next++)}`;
}

function review(s: LabelState, ids: readonly string[]): void {
  for (const id of ids) s.reviewed[id] = true;
}

export type PartitionResult = 'ok' | 'conflict';

/**
 * Applies the owner's partition of one displayed group: members with the same letter are duplicates,
 * `null` = unique. Only relations AMONG the members change; earlier links of a member to photos outside
 * the group are kept (the outsiders join that member's new part). If two different parts were linked to
 * the same outside cluster, that contradicts earlier labels → returns 'conflict' unless `force`
 * (then the outsiders stay with the first part).
 */
export function applyPartition(
  s: LabelState,
  ids: readonly string[],
  letters: readonly (string | null)[],
  force = false,
): PartitionResult {
  const inGroup = new Set(ids);
  const outsiders = new Map<string, string[]>(); // old cluster → ids outside this group
  for (const [id, c] of Object.entries(s.cluster)) {
    if (inGroup.has(id)) continue;
    const list = outsiders.get(c);
    if (list) list.push(id);
    else outsiders.set(c, [id]);
  }
  const parts = new Map<string, string[]>();
  ids.forEach((id, i) => {
    const key = letters[i] ?? `solo:${id}`;
    const list = parts.get(key);
    if (list) list.push(id);
    else parts.set(key, [id]);
  });
  const owner = new Map<string, string>(); // outside cluster → part key
  let conflict = false;
  for (const [key, members] of parts) {
    for (const m of members) {
      const c = s.cluster[m];
      if (c === undefined || !outsiders.has(c)) continue;
      const o = owner.get(c);
      if (o === undefined) owner.set(c, key);
      else if (o !== key) conflict = true;
    }
  }
  if (conflict && !force) return 'conflict';
  for (const [key, members] of parts) {
    const nc = newCluster(s);
    for (const m of members) s.cluster[m] = nc;
    for (const [c, o] of owner)
      if (o === key) for (const out of outsiders.get(c) ?? []) s.cluster[out] = nc;
  }
  review(s, ids);
  return 'ok';
}

/** "Correct": all members are one true cluster (merged with clusters they already belonged to). */
export function markSame(s: LabelState, ids: readonly string[]): void {
  applyPartition(
    s,
    ids,
    ids.map(() => 'A'),
  );
}

/** "Wrong": no two members are duplicates of each other (links to outside photos kept). */
export function markAllDifferent(
  s: LabelState,
  ids: readonly string[],
  force = false,
): PartitionResult {
  return applyPartition(
    s,
    ids,
    ids.map(() => null),
    force,
  );
}

export function markReviewed(s: LabelState, ids: readonly string[]): void {
  review(s, ids);
}

export function dupTruth(s: LabelState): DupTruth {
  return {
    cluster: new Map(Object.entries(s.cluster)),
    reviewed: new Set(Object.keys(s.reviewed)),
  };
}

/** Drops duplicate labels (clusters + reviewed) only; junk labels, salt and ids stay. */
export function resetDupLabels(s: LabelState): void {
  s.cluster = {};
  s.reviewed = {};
  saveLabels(s);
}

/** Drops junk labels (incl. the sampled flags) only; duplicate labels, salt and ids stay. */
export function resetJunkLabels(s: LabelState): void {
  s.junk = {};
  s.junkSampled = {};
  saveLabels(s);
}

export function resetLabels(): LabelState {
  const s = fresh();
  saveLabels(s);
  return s;
}

/** Salted id for exports (SHA-256(salt|id), 16 hex). */
export async function exportId(salt: string, id: string): Promise<string> {
  const d = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${salt}|${id}`)),
  );
  return Array.from(d.subarray(0, 8), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function downloadJson(name: string, data: unknown): void {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' }),
  );
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
