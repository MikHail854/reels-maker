/** One file considered for exact-duplicate detection (prd 3.1.4). */
export type ExactDupCandidate = {
  readonly id: string;
  readonly sizeBytes: number;
  /** Hex SHA-256 of the first and last 64 KB (computed by media-web `partialHash`). */
  readonly headTailHash: string;
  /** Capture instant, epoch ms UTC. */
  readonly capturedAt: number;
  readonly relativePath: string;
};

/** An item excluded as an exact copy of `duplicateOf` (prd 2.3, prd 3.1.4). */
export type ExactDuplicate = {
  readonly itemId: string;
  readonly reason: 'exact_duplicate';
  readonly duplicateOf: string;
};

/** Result of {@link findExactDuplicates}. */
export type ExactDupResult = {
  /** Ids that stay (one per group of identical files, plus every unique file), input order. */
  readonly keptIds: ReadonlyArray<string>;
  /** Excluded copies, each pointing to the kept file of its group. */
  readonly duplicates: ReadonlyArray<ExactDuplicate>;
};

/**
 * Keeper order inside a group (prd 3.1.4): earliest `capturedAt`, tie → shortest path;
 * then path and id for a deterministic result.
 */
function compareKeeper(a: ExactDupCandidate, b: ExactDupCandidate): number {
  return (
    a.capturedAt - b.capturedAt ||
    a.relativePath.length - b.relativePath.length ||
    (a.relativePath < b.relativePath ? -1 : a.relativePath > b.relativePath ? 1 : 0) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

/**
 * Ids of files whose size is shared with at least one other file. Only these need a partial hash
 * (prd 3.1.4: a duplicate has the same `size`), which keeps hashing off most files.
 */
export function idsWithSharedSize(
  files: ReadonlyArray<{ readonly id: string; readonly sizeBytes: number }>,
): ReadonlyArray<string> {
  const counts = new Map<number, number>();
  for (const f of files) counts.set(f.sizeBytes, (counts.get(f.sizeBytes) ?? 0) + 1);
  return files.filter((f) => (counts.get(f.sizeBytes) ?? 0) > 1).map((f) => f.id);
}

/**
 * Exact duplicates before analysis (prd 3.1.4): files with the same size and the same SHA-256 of
 * the first and last 64 KB form a group; the earliest `capturedAt` (tie: shortest path) is kept,
 * the others become `exact_duplicate` with `duplicateOf` = the kept id.
 */
export function findExactDuplicates(candidates: ReadonlyArray<ExactDupCandidate>): ExactDupResult {
  const groups = new Map<string, ExactDupCandidate[]>();
  for (const c of candidates) {
    const key = `${String(c.sizeBytes)}:${c.headTailHash}`;
    const group = groups.get(key);
    if (group) group.push(c);
    else groups.set(key, [c]);
  }
  const duplicateOf = new Map<string, string>();
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const [keeper, ...copies] = [...group].sort(compareKeeper);
    if (keeper === undefined) continue;
    for (const copy of copies) duplicateOf.set(copy.id, keeper.id);
  }
  const keptIds: string[] = [];
  const duplicates: ExactDuplicate[] = [];
  for (const c of candidates) {
    const of = duplicateOf.get(c.id);
    if (of === undefined) keptIds.push(c.id);
    else duplicates.push({ itemId: c.id, reason: 'exact_duplicate', duplicateOf: of });
  }
  return { keptIds, duplicates };
}
