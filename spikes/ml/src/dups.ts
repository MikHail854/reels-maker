/** Near-duplicate grouping (prd 3.4) and its evaluation against product-owner labels. */
import { hamming } from './imageMetrics';
import { cosine } from './scoring';

export type DupItem = {
  readonly id: string;
  readonly timeMs: number;
  readonly dHash: string;
  readonly emb: Float32Array | null;
};
/** Indices refer to the time-sorted item list. */
export type Pair = {
  readonly a: number;
  readonly b: number;
  readonly dtSec: number;
  readonly cos: number | null;
  readonly ham: number;
};
/** `cos`/`ham` = null disables that criterion. */
export type DupSetting = {
  readonly windowSec: number;
  readonly cos: number | null;
  readonly ham: number | null;
};

/** prd 3.4.1: items sorted by capture time; all pairs within `maxWindowSec`. */
export function candidatePairs(sorted: readonly DupItem[], maxWindowSec: number): Pair[] {
  const pairs: Pair[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const a = sorted[i];
    if (!a) continue;
    for (let j = i + 1; j < sorted.length; j++) {
      const b = sorted[j];
      if (!b) continue;
      const dtSec = (b.timeMs - a.timeMs) / 1000;
      if (dtSec > maxWindowSec) break;
      pairs.push({
        a: i,
        b: j,
        dtSec,
        cos: a.emb && b.emb ? cosine(a.emb, b.emb) : null,
        ham: hamming(a.dHash, b.dHash),
      });
    }
  }
  return pairs;
}

function find(parent: Int32Array, x: number): number {
  let r = x;
  while (parent[r] !== r) r = parent[r] ?? r;
  let c = x;
  while (parent[c] !== r) {
    const next = parent[c] ?? r;
    parent[c] = r;
    c = next;
  }
  return r;
}

/**
 * prd 3.4.2–3.4.3: a pair is similar if (cos ≥ T_cos) OR (hamming ≤ T_ham). A disabled criterion
 * (null) or a missing embedding on either photo simply drops the cosine term for that pair, so
 * with no embeddings at all this is the dHash-only degraded mode (prd 3.2.6). Groups = union-find components. Returns the component root per item index.
 */
export function components(n: number, pairs: readonly Pair[], s: DupSetting): Int32Array {
  const parent = Int32Array.from({ length: n }, (_, i) => i);
  for (const p of pairs) {
    if (p.dtSec > s.windowSec) continue;
    const byCos = s.cos !== null && p.cos !== null && p.cos >= s.cos;
    const byHam = s.ham !== null && p.ham <= s.ham;
    if (byCos || byHam) {
      const ra = find(parent, p.a);
      const rb = find(parent, p.b);
      if (ra !== rb) parent[ra] = rb;
    }
  }
  for (let i = 0; i < n; i++) parent[i] = find(parent, i);
  return parent;
}

/** Groups with ≥ 2 members, as index lists in time order. */
export function groupsOf(comp: Int32Array): number[][] {
  const byRoot = new Map<number, number[]>();
  comp.forEach((root, i) => {
    const g = byRoot.get(root);
    if (g) g.push(i);
    else byRoot.set(root, [i]);
  });
  return [...byRoot.values()].filter((g) => g.length > 1);
}

/** Ground truth: item id → true cluster id; items absent from `cluster` but reviewed are singletons. */
export type DupTruth = {
  readonly cluster: ReadonlyMap<string, string>;
  readonly reviewed: ReadonlySet<string>;
};

export type DupScore = {
  readonly predPairs: number;
  readonly tp: number;
  readonly truePairs: number;
  readonly precision: number | null;
  readonly recall: number | null;
  readonly groups: number;
  readonly reviewedGroups: number;
  readonly pureGroups: number;
};

const pairsOf = (n: number): number => (n * (n - 1)) / 2;

/** Pair-level precision/recall over reviewed items + group purity (all members in one true cluster). */
export function scoreDups(items: readonly DupItem[], comp: Int32Array, truth: DupTruth): DupScore {
  const truthOf = (id: string): string => truth.cluster.get(id) ?? `self:${id}`;
  let predPairs = 0;
  let tp = 0;
  let reviewedGroups = 0;
  let pureGroups = 0;
  const groups = groupsOf(comp);
  for (const g of groups) {
    const ids = g.map((i) => items[i]?.id ?? '');
    const rev = ids.filter((id) => truth.reviewed.has(id));
    predPairs += pairsOf(rev.length);
    const counts = new Map<string, number>();
    for (const id of rev) counts.set(truthOf(id), (counts.get(truthOf(id)) ?? 0) + 1);
    for (const c of counts.values()) tp += pairsOf(c);
    if (rev.length === ids.length) {
      reviewedGroups++;
      if (counts.size === 1) pureGroups++;
    }
  }
  const trueCounts = new Map<string, number>();
  for (const id of truth.reviewed)
    trueCounts.set(truthOf(id), (trueCounts.get(truthOf(id)) ?? 0) + 1);
  let truePairs = 0;
  for (const c of trueCounts.values()) truePairs += pairsOf(c);
  return {
    predPairs,
    tp,
    truePairs,
    precision: predPairs ? tp / predPairs : null,
    recall: truePairs ? tp / truePairs : null,
    groups: groups.length,
    reviewedGroups,
    pureGroups,
  };
}
