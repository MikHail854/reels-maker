import { describe, expect, it } from 'vitest';

import {
  allOf,
  chapterKindCaps,
  fitsKindCaps,
  KIND_FACTOR,
  kindCapFilter,
  kindFactor,
  type SubjectKind,
  subjectKind,
  type SubjectScores,
  SUBJECT_LABELS,
} from '../src/index';
import { makeFaces, makeFeatures } from './factories';

/** Subject scores: `label` gets `p`, the rest share `1 − p` equally. */
function scores(label: SubjectKind, p: number): SubjectScores {
  const rest = (1 - p) / (SUBJECT_LABELS.length - 1);
  return Object.fromEntries(
    SUBJECT_LABELS.map((l) => [l, l === label ? p : rest]),
  ) as unknown as SubjectScores;
}

const allZero = scores('people', 0);

describe('subjectKind', () => {
  // prd 3.15.3: face box area ≥ 1 % of the frame
  it('is people when a face box covers exactly 1 % of the frame', () => {
    const faces = makeFaces({ boxes: [{ x: 0, y: 0, w: 0.1, h: 0.1 }] });

    expect(subjectKind(makeFeatures({ faces, subject: scores('food', 0.9) }))).toBe('people');
  });

  // prd 3.15.3
  it('ignores faces smaller than 1 % of the frame', () => {
    const faces = makeFaces({ boxes: [{ x: 0, y: 0, w: 0.1, h: 0.099 }] });

    expect(subjectKind(makeFeatures({ faces, subject: scores('food', 0.9) }))).toBe('food');
  });

  // prd 3.15.3: faces count without subject scores
  it('is people from a large face when subject is null', () => {
    expect(subjectKind(makeFeatures({ faces: makeFaces(), subject: null }))).toBe('people');
  });

  // prd 3.15.3
  it('is people when subject.people is exactly 0.35', () => {
    const subject = { ...scores('landscape', 0.6), people: 0.35 };

    expect(subjectKind(makeFeatures({ subject }))).toBe('people');
  });

  // prd 3.15.3
  it('is the argmax label when subject.people is just below 0.35', () => {
    const subject = { ...scores('landscape', 0.6), people: 0.3499 };

    expect(subjectKind(makeFeatures({ subject }))).toBe('landscape');
  });

  // prd 3.15.3
  it('breaks argmax ties by SUBJECT_LABELS order', () => {
    const subject = { ...allZero, interior: 0.4, food: 0.4, utility: 0.2 };

    expect(subjectKind(makeFeatures({ subject }))).toBe('food');
  });

  // prd 3.15.3
  it('is null without subject scores and without a qualifying face', () => {
    expect(subjectKind(makeFeatures({ subject: null, faces: null }))).toBeNull();
    const tiny = makeFaces({ boxes: [{ x: 0, y: 0, w: 0.01, h: 0.01 }] });
    expect(subjectKind(makeFeatures({ subject: null, faces: tiny }))).toBeNull();
    expect(subjectKind(null)).toBeNull();
  });

  // prd 3.15.3
  it('ignores a faces record with count 0', () => {
    const faces = { count: 0, boxes: [], smile: 0, eyesOpen: 0, jawOpen: 0, identities: [] };

    expect(subjectKind(makeFeatures({ faces, subject: scores('city', 0.9) }))).toBe('city');
  });
});

describe('kindFactor', () => {
  // prd 3.15.3
  it('penalizes food 0.75, utility 0.6, interior 0.8 and nothing else', () => {
    expect(kindFactor('food')).toBe(0.75);
    expect(kindFactor('utility')).toBe(0.6);
    expect(kindFactor('interior')).toBe(0.8);
    for (const k of ['people', 'landscape', 'city', 'nightlife', 'animal'] as const) {
      expect(kindFactor(k)).toBe(1);
    }
    expect(Object.keys(KIND_FACTOR).sort()).toEqual([...SUBJECT_LABELS].sort());
  });

  // prd 3.15.3
  it('is 1 for an unknown kind', () => {
    expect(kindFactor(null)).toBe(1);
  });
});

describe('kind caps', () => {
  const food = { kind: 'food' as const };
  const city = { kind: 'city' as const };
  const unknown = { kind: null };

  // prd 3.15.3
  it('allows a kind until its cap is reached', () => {
    expect(fitsKindCaps('food', [city], { food: 1 })).toBe(true);
    expect(fitsKindCaps('food', [city, food], { food: 1 })).toBe(false);
  });

  it('never limits uncapped or unknown kinds', () => {
    expect(fitsKindCaps('city', [city, city], { food: 1 })).toBe(true);
    expect(fitsKindCaps(null, [unknown, unknown], { food: 0 })).toBe(true);
  });

  // prd 3.15.3: chapter caps food ceil(N/4), utility 1
  it('caps chapter food at ceil(N / 4) and utility at 1', () => {
    expect(chapterKindCaps(3)).toEqual({ food: 1, utility: 1 });
    expect(chapterKindCaps(5)).toEqual({ food: 2, utility: 1 });
    expect(chapterKindCaps(10)).toEqual({ food: 3, utility: 1 });
  });

  it('composes filters with allOf', () => {
    const notCity = (c: { kind: SubjectKind | null }) => c.kind !== 'city';
    const filter = allOf(kindCapFilter({ food: 1 }), notCity);

    expect(filter(food, [])).toBe(true);
    expect(filter(food, [food])).toBe(false);
    expect(filter(city, [])).toBe(false);
  });
});
