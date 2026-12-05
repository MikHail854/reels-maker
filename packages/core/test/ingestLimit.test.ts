import { describe, expect, it } from 'vitest';

import { MAX_MEDIA_FILES, MAX_PHOTO_BYTES, MAX_VIDEO_BYTES } from '../src/constants';
import {
  applyMediaLimit,
  compareCaptureOrder,
  excludeReasonForError,
  maxFileBytes,
  overLimitIds,
} from '../src/ingest/limit';
import type { ExcludedItem } from '../src/types/plan';

function item(id: string, capturedAt: number, relativePath = id) {
  return { id, capturedAt, relativePath };
}

describe('compareCaptureOrder', () => {
  it('orders by capturedAt, then path, then id', () => {
    const items = [item('c', 2, 'b'), item('b', 1, 'z'), item('a2', 2, 'a'), item('a1', 2, 'a')];

    const sorted = [...items].sort(compareCaptureOrder).map((i) => i.id);

    expect(sorted).toEqual(['b', 'a1', 'a2', 'c']);
  });
});

describe('overLimitIds', () => {
  it('returns nothing when the count is within the limit', () => {
    expect(overLimitIds([item('a', 1), item('b', 2)], 2).size).toBe(0);
  });

  it('drops the latest items beyond the limit', () => {
    // prd 3.1.3: the first N by capture order are kept
    const dropped = overLimitIds([item('c', 3), item('a', 1), item('b', 2)], 2);

    expect([...dropped]).toEqual(['c']);
  });

  it('uses the PRD limit of 3000 by default', () => {
    // prd 3.1.3
    const items = Array.from({ length: MAX_MEDIA_FILES + 1 }, (_, i) => item(`i${String(i)}`, i));

    expect([...overLimitIds(items)]).toEqual([`i${String(MAX_MEDIA_FILES)}`]);
  });
});

describe('applyMediaLimit', () => {
  it('removes copies of dropped items together with them', () => {
    // prd 2.3: duplicateOf must point to an item that stays
    const excluded: ExcludedItem[] = [
      { itemId: 'copyOfLate', reason: 'exact_duplicate', duplicateOf: 'late' },
      { itemId: 'copyOfEarly', reason: 'exact_duplicate', duplicateOf: 'early' },
      { itemId: 'big', reason: 'unsupported' },
    ];

    const result = applyMediaLimit([item('late', 9), item('early', 1)], excluded, 1);

    expect([...result.leavingIds].sort()).toEqual(['copyOfLate', 'late']);
    expect(result.excluded).toEqual([excluded[1], excluded[2]]);
    expect(result.droppedCount).toBe(1);
  });

  it('keeps everything when within the limit', () => {
    const excluded: ExcludedItem[] = [{ itemId: 'x', reason: 'out_of_range' }];

    const result = applyMediaLimit([item('a', 1)], excluded);

    expect(result.leavingIds.size).toBe(0);
    expect(result.excluded).toEqual(excluded);
    expect(result.droppedCount).toBe(0);
  });
});

describe('excludeReasonForError', () => {
  it('maps E_FILE_TOO_LARGE to unsupported and other errors to decode_failed', () => {
    // prd 3.1.3, prd §4
    expect(excludeReasonForError('E_FILE_TOO_LARGE')).toBe('unsupported');
    expect(excludeReasonForError('E_DECODE_FAILED')).toBe('decode_failed');
    expect(excludeReasonForError('E_INTERNAL')).toBe('decode_failed');
  });
});

describe('maxFileBytes', () => {
  it('returns 50 MiB for photos and 8 GiB for videos', () => {
    // prd 3.1.3
    expect(maxFileBytes('photo')).toBe(MAX_PHOTO_BYTES);
    expect(maxFileBytes('video')).toBe(MAX_VIDEO_BYTES);
    expect(MAX_PHOTO_BYTES).toBe(52_428_800);
    expect(MAX_VIDEO_BYTES).toBe(8_589_934_592);
  });
});
