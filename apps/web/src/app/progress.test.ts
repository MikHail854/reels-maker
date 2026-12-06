import { describe, expect, it } from 'vitest';

import { stageRows } from './progress';

describe('stageRows', () => {
  it('marks ingest active and the rest waiting when no progress arrived yet', () => {
    const rows = stageRows(null);

    expect(rows.map((r) => r.status)).toEqual(['active', 'waiting', 'waiting', 'waiting']);
  });

  it('marks ingest done and hashing active with counts when hashing runs', () => {
    const rows = stageRows({ stage: 'ingest', phase: 'hash', done: 4, total: 9 });

    expect(rows.map((r) => r.status)).toEqual(['done', 'active', 'waiting', 'waiting']);
    expect(rows[1]).toMatchObject({ done: 4, total: 9, fromCache: null });
  });

  it('shows analysis counts and cache hits when the analysis runs', () => {
    const rows = stageRows({ stage: 'analysis', done: 10, total: 40, fromCache: 6 });

    expect(rows[2]).toMatchObject({ status: 'active', done: 10, total: 40, fromCache: 6 });
  });

  it('marks every earlier stage done when the plan is built', () => {
    const rows = stageRows({ stage: 'plan' });

    expect(rows.map((r) => r.status)).toEqual(['done', 'done', 'done', 'active']);
    expect(rows[3]).toMatchObject({ done: null, total: null });
  });
});
