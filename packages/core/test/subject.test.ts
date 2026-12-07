import { describe, expect, it } from 'vitest';

import {
  allOf,
  chapterKindCaps,
  FACELESS_PEOPLE_FACTOR,
  fitsKindCaps,
  isFacelessPeople,
  KIND_FACTOR,
  kindCapFilter,
  kindFactor,
  type PhotoIdentity,
  photoKind,
  STRANGER_BESIDE_MEMBER_FACTOR,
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
/** Every subject label at 0. */
const noScores = Object.fromEntries(SUBJECT_LABELS.map((l) => [l, 0])) as unknown as SubjectScores;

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
    expect(Object.keys(KIND_FACTOR).sort()).toEqual([...SUBJECT_LABELS, 'stranger'].sort());
  });

  // prd 3.15.3
  it('is 1 for an unknown kind', () => {
    expect(kindFactor(null)).toBe(1);
  });
});

/**
 * Identity view with the given member / stranger face areas (one face with identity at least) in
 * a trip with members; `patch` overrides the rest (e.g. `unknownFace`, `tripHasMembers`).
 */
function identity(
  memberFace: number | null,
  strangerFace: number | null,
  patch: Partial<PhotoIdentity> = {},
): PhotoIdentity {
  return {
    faces: [],
    memberFace,
    strangerFace,
    unknownFace: null,
    hasIdentities: true,
    tripHasMembers: true,
    ...patch,
  };
}

/** One 9 % face without an identity (unaligned) in a trip with members. */
const noIdentities: PhotoIdentity = {
  faces: [{ cluster: null, member: false }],
  memberFace: null,
  strangerFace: null,
  unknownFace: 0.09,
  hasIdentities: false,
  tripHasMembers: true,
};

describe('subjectKind with face identities', () => {
  const bigFace = makeFaces({ boxes: [{ x: 0, y: 0, w: 0.3, h: 0.3 }] });

  // prd 3.16.3: people needs a member face ≥ 1 %
  it('is people when a member face covers exactly 1 % of the frame', () => {
    const f = makeFeatures({ faces: bigFace, subject: scores('food', 0.9) });

    expect(subjectKind(f, identity(0.01, 0.2))).toBe('people');
  });

  // prd 3.16.3: largest face a stranger ≥ 1 %, no member face ≥ 1 %
  it('is stranger when a stranger face covers 1 % and the member face is smaller than 1 %', () => {
    const f = makeFeatures({ faces: bigFace, subject: scores('people', 0.9) });

    expect(subjectKind(f, identity(0.0099, 0.01))).toBe('stranger');
  });

  // prd 3.16.3: subject.people ≥ 0.35 counts only without a stranger face ≥ 1 %
  it('is people from subject.people when the stranger face is below 1 % and the trip has no members', () => {
    const f = makeFeatures({ faces: bigFace, subject: scores('people', 0.35) });

    expect(subjectKind(f, identity(null, 0.0099, { tripHasMembers: false }))).toBe('people');
  });

  // prd 3.16.3: big faces without a member cluster do not make `people`
  it('is the argmax label when only small faces have identities', () => {
    const f = makeFeatures({ faces: bigFace, subject: scores('city', 0.9) });

    expect(subjectKind(f, identity(0.005, 0.005))).toBe('city');
  });

  // prd 3.16.3 degraded / per-photo fallback: no face of the photo has an identity
  it('uses the prd 3.15.3 face rule when no face of the photo has an identity', () => {
    const f = makeFeatures({ faces: bigFace, subject: scores('food', 0.9) });

    expect(subjectKind(f, noIdentities)).toBe('people');
    expect(subjectKind(f, null)).toBe('people');
  });
});

describe('kindFactor with face identities', () => {
  // prd 3.16.3: a stranger face ≥ 50 % of the largest member face → × 0.7
  it('is 0.7 for people with a stranger face of exactly half the member face area', () => {
    expect(kindFactor('people', identity(0.04, 0.02))).toBeCloseTo(STRANGER_BESIDE_MEMBER_FACTOR);
    expect(STRANGER_BESIDE_MEMBER_FACTOR).toBe(0.7);
  });

  // prd 3.16.3
  it('is unchanged when the stranger face is below half the member face area', () => {
    expect(kindFactor('people', identity(0.04, 0.0199))).toBe(1);
  });

  // prd 3.16.3: multiplier on the photo's kind factor
  it('multiplies the kind factor of a penalised kind', () => {
    expect(kindFactor('food', identity(0.04, 0.03))).toBeCloseTo(0.75 * 0.7, 12);
  });

  it('is unchanged without a member face, without a stranger face or without identities', () => {
    expect(kindFactor('people', identity(null, 0.05))).toBe(1);
    expect(kindFactor('people', identity(0.05, null))).toBe(1);
    expect(kindFactor('people', noIdentities)).toBe(1);
  });

  // prd 3.16.3: stranger photos are no candidates; their own factor is not multiplied
  it('uses the stranger kind factor as is', () => {
    expect(kindFactor('stranger', identity(0.005, 0.05))).toBe(KIND_FACTOR.stranger);
    expect(KIND_FACTOR.stranger).toBe(0.5);
  });
});

describe('subjectKind — unidentified vs stranger faces (prd 3.16.3)', () => {
  const f = makeFeatures({ faces: makeFaces(), subject: scores('food', 0.9) });

  // prd 3.16.3: an unidentified face ≥ 1 % at least as large as the largest stranger face → people
  it('is people when the unidentified face equals the largest stranger face', () => {
    expect(subjectKind(f, identity(null, 0.02, { unknownFace: 0.02 }))).toBe('people');
  });

  // prd 3.16.3
  it('is stranger when the stranger face is larger than the unidentified face', () => {
    expect(subjectKind(f, identity(null, 0.03, { unknownFace: 0.02 }))).toBe('stranger');
  });

  // prd 3.16.3: an unaligned large face never makes the photo `stranger` (prd 3.15.3 rule)
  it('is people when the unidentified face is larger than the stranger face', () => {
    expect(subjectKind(f, identity(null, 0.02, { unknownFace: 0.03 }))).toBe('people');
  });

  // prd 3.16.3, prd 3.15.3: unidentified face ≥ 1 % alone keeps the face rule
  it('is people when an unidentified face covers exactly 1 % and there is no stranger face', () => {
    expect(subjectKind(f, identity(null, null, { unknownFace: 0.01 }))).toBe('people');
  });

  // prd 3.16.3: below 1 % the unidentified face does not decide the kind
  it('is the argmax label when the unidentified face is below 1 %', () => {
    const noPeople = makeFeatures({ faces: makeFaces(), subject: scores('food', 0.9) });

    expect(subjectKind(noPeople, identity(null, null, { unknownFace: 0.0099 }))).toBe('food');
  });
});

describe('subjectKind — no members, no strangers (prd 3.16.3)', () => {
  const f = makeFeatures({ faces: makeFaces(), subject: scores('food', 0.9) });
  const noMembers = { tripHasMembers: false };

  // prd 3.16.3: without member clusters a stranger face ≥ 1 % counts like an unidentified face
  it('is people with factor 1 for a 2 % non-member face when the trip has no members', () => {
    expect(photoKind(f, identity(null, 0.02, noMembers))).toEqual({
      kind: 'people',
      factor: 1,
      facelessPeople: false,
    });
  });

  // prd 3.16.3
  it('is people for a non-member face of exactly 1 % when the trip has no members', () => {
    expect(subjectKind(f, identity(null, 0.01, noMembers))).toBe('people');
  });

  // prd 3.16.3: below 1 % the non-member face does not decide the kind
  it('is the argmax label for a non-member face below 1 % when the trip has no members', () => {
    expect(subjectKind(f, identity(null, 0.0099, noMembers))).toBe('food');
  });

  // prd 3.16.3: the same face is a stranger once the trip has members
  it('is stranger for the same 2 % non-member face when the trip has members', () => {
    expect(subjectKind(f, identity(null, 0.02))).toBe('stranger');
  });
});

describe('faceless people (prd 3.16.3)', () => {
  /** Subject with `people` at `p` and the other mass on city (0.6 of the rest) and landscape. */
  function peopleSubject(p: number): SubjectScores {
    return { ...noScores, people: p, city: (1 - p) * 0.6, landscape: (1 - p) * 0.4 };
  }

  // prd 3.16.3: kind = argmax of the other labels, kindFactor × 0.7
  it('is the argmax of the other labels with factor 0.7 when no member face is present', () => {
    const f = makeFeatures({ faces: null, subject: peopleSubject(0.8) });

    expect(photoKind(f, identity(null, null))).toEqual({
      kind: 'city',
      factor: FACELESS_PEOPLE_FACTOR,
      facelessPeople: true,
    });
    expect(FACELESS_PEOPLE_FACTOR).toBe(0.7);
  });

  // prd 3.16.3: the 0.7 multiplies the factor of a penalised kind
  it('multiplies the kind factor of the other argmax label', () => {
    const subject = { ...noScores, people: 0.5, food: 0.3, city: 0.2 };
    const f = makeFeatures({ faces: null, subject });

    const r = photoKind(f, identity(null, null));

    expect(r.kind).toBe('food');
    expect(r.factor).toBeCloseTo(0.75 * 0.7, 12);
  });

  // prd 3.16.3: subject.people ≥ 0.35 — exact boundary
  it('applies when subject.people is exactly 0.35', () => {
    const f = makeFeatures({ faces: null, subject: { ...noScores, people: 0.35, city: 0.33 } });

    const r = photoKind(f, identity(null, null));

    expect(r).toEqual({ kind: 'city', factor: 0.7, facelessPeople: true });
  });

  // prd 3.16.3
  it('applies below 0.35 when people is still the argmax label', () => {
    const f = makeFeatures({ faces: null, subject: { ...noScores, people: 0.34, city: 0.33 } });

    expect(photoKind(f, identity(null, null))).toEqual({
      kind: 'city',
      factor: 0.7,
      facelessPeople: true,
    });
  });

  // prd 3.16.3: below 0.35 and not the argmax → plain argmax, no factor
  it('does not apply when subject.people is below 0.35 and not the argmax', () => {
    const f = makeFeatures({ faces: null, subject: { ...noScores, people: 0.3499, city: 0.6 } });

    expect(photoKind(f, identity(null, null))).toEqual({
      kind: 'city',
      factor: 1,
      facelessPeople: false,
    });
  });

  // prd 3.16.3: only in a trip with ≥ 1 member cluster
  it('keeps people when the trip has no members', () => {
    const f = makeFeatures({ faces: null, subject: peopleSubject(0.8) });

    expect(photoKind(f, identity(null, null, { tripHasMembers: false }))).toEqual({
      kind: 'people',
      factor: 1,
      facelessPeople: false,
    });
  });

  // prd 3.16.3: a member face < 1 % (full-body shot) keeps people via subject.people
  it('keeps people when a member face is smaller than 1 %', () => {
    const f = makeFeatures({ faces: makeFaces(), subject: peopleSubject(0.8) });

    expect(photoKind(f, identity(0.005, null))).toEqual({
      kind: 'people',
      factor: 1,
      facelessPeople: false,
    });
  });

  // prd 3.16.3: stranger and unidentified faces below 1 % do not count as faces
  it('applies when only stranger and unidentified faces below 1 % are present', () => {
    const f = makeFeatures({ faces: makeFaces(), subject: peopleSubject(0.8) });

    const r = photoKind(f, identity(null, 0.0099, { unknownFace: 0.0099 }));

    expect(r).toEqual({ kind: 'city', factor: 0.7, facelessPeople: true });
  });

  // prd 3.16.3: an unidentified face ≥ 1 % keeps the prd 3.15.3 rule
  it('does not apply when an unidentified face covers 1 %', () => {
    const f = makeFeatures({ faces: makeFaces(), subject: peopleSubject(0.8) });

    expect(photoKind(f, identity(null, null, { unknownFace: 0.01 }))).toEqual({
      kind: 'people',
      factor: 1,
      facelessPeople: false,
    });
  });

  // prd 3.16.3: a stranger face ≥ 1 % decides the kind (`stranger`), not the faceless rule
  it('does not apply when a stranger face covers 1 %', () => {
    const f = makeFeatures({ faces: makeFaces(), subject: peopleSubject(0.8) });

    expect(photoKind(f, identity(null, 0.01))).toEqual({
      kind: 'stranger',
      factor: KIND_FACTOR.stranger,
      facelessPeople: false,
    });
  });

  it('is false without identity, features or subject scores', () => {
    const f = makeFeatures({ faces: null, subject: peopleSubject(0.8) });

    expect(isFacelessPeople(f, null)).toBe(false);
    expect(isFacelessPeople(null, identity(null, null))).toBe(false);
    expect(isFacelessPeople(makeFeatures({ subject: null }), identity(null, null))).toBe(false);
  });

  // prd 3.16.3: the faceless multiplier never applies to `stranger`
  it('leaves the stranger kind factor unchanged in kindFactor', () => {
    expect(kindFactor('landscape', null, true)).toBeCloseTo(0.7, 12);
    expect(kindFactor('stranger', null, true)).toBe(KIND_FACTOR.stranger);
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
