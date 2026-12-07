import { describe, expect, it } from 'vitest';

import {
  ACCIDENTAL_MAX_COLORFULNESS,
  ACCIDENTAL_MAX_EXPOSURE,
  BLUR_TILE_MAX_ABS,
  BLUR_TILE_MAX_REL,
  BLURRY_FACE_EXEMPT_MIN_AREA,
  classifyJunk,
  DARK_MAX_EXPOSURE,
  DOCUMENT_SUSPECT_MIN_SCORE,
  type ItemFeatures,
  type PhotoItem,
  tier1Junk,
  tier1Suspect,
  tier2Junk,
} from '../src/index';
import { makeFaces, makeFeatures, makePhoto } from './factories';

const SHARP = 0.8;
const BELOW = (x: number): number => x - 1e-9;

function photo(features: Partial<ItemFeatures> = {}, item: Partial<PhotoItem> = {}): PhotoItem {
  return makePhoto({ features: makeFeatures(features), ...item });
}

function zeroShot(document: number): ItemFeatures['zeroShot'] {
  return { travel: 1 - document, screenshot: 0, document, accidental: 0 };
}

describe('junk thresholds', () => {
  it('match the PRD numbers', () => {
    // prd 3.3.3–6, 3.15.2
    expect([
      ACCIDENTAL_MAX_EXPOSURE,
      ACCIDENTAL_MAX_COLORFULNESS,
      DARK_MAX_EXPOSURE,
      BLUR_TILE_MAX_ABS,
      BLUR_TILE_MAX_REL,
      BLURRY_FACE_EXEMPT_MIN_AREA,
      DOCUMENT_SUSPECT_MIN_SCORE,
    ]).toEqual([0.1, 0.05, 0.15, 500, 0.05, 0.05, 0.6]);
  });
});

describe('tier1Junk', () => {
  it('flags screenshot when a PNG has no camera Make', () => {
    // prd 3.3.1
    expect(tier1Junk(photo({}, { format: 'png', device: null }))).toBe('screenshot');
  });

  it('keeps a PNG with a camera Make', () => {
    // prd 3.3.1
    expect(tier1Junk(photo({}, { format: 'png', device: 'Apple iPhone 15' }))).toBeNull();
  });

  it('keeps a JPEG without a camera Make', () => {
    // prd 3.3.1: PNG only
    expect(tier1Junk(photo({}, { format: 'jpeg', device: null }))).toBeNull();
  });

  it('ignores zeroShot.screenshot', () => {
    // prd 3.3.1: no zero-shot term
    const p = photo({ zeroShot: { travel: 0, screenshot: 1, document: 0, accidental: 0 } });

    expect(tier1Junk(p)).toBeNull();
  });

  it('flags screenshot when features are not computed yet', () => {
    // prd 3.3: rule 1 needs only tier 1 (metadata)
    expect(tier1Junk(makePhoto({ format: 'png', device: null, features: null }))).toBe(
      'screenshot',
    );
  });
});

describe('tier1Suspect', () => {
  it('marks a document suspect when zeroShot.document equals 0.60', () => {
    // prd 3.3.6
    expect(tier1Suspect(photo({ zeroShot: zeroShot(0.6) }))).toBe('document');
  });

  it('does not mark a suspect when zeroShot.document is just below 0.60', () => {
    // prd 3.3.6
    expect(tier1Suspect(photo({ zeroShot: zeroShot(BELOW(0.6)) }))).toBeNull();
  });

  it('marks a document suspect when zeroShot.document is above 0.60', () => {
    // prd 3.3.6
    expect(tier1Suspect(photo({ zeroShot: zeroShot(0.9) }))).toBe('document');
  });

  it('does not mark a suspect when zeroShot is null', () => {
    // prd 3.2.6: embedding model failed → no suspect check
    expect(tier1Suspect(photo({ zeroShot: null, embedding: null, aesthetic: null }))).toBeNull();
  });

  it('does not mark a suspect when features are null', () => {
    expect(tier1Suspect(makePhoto({ features: null }))).toBeNull();
  });
});

describe('tier2Junk accidental', () => {
  it('flags accidental when exposure and colorfulness are both below thresholds', () => {
    // prd 3.3.3
    const p = photo({ exposure: BELOW(0.1), colorfulness: BELOW(0.05) });

    expect(tier2Junk(p, SHARP)).toBe('accidental');
  });

  it('falls through to dark when exposure equals 0.10', () => {
    // prd 3.3.3 strict "<"; 0.10 < 0.15 → rule 4
    const p = photo({ exposure: 0.1, colorfulness: 0 });

    expect(tier2Junk(p, SHARP)).toBe('dark');
  });

  it('falls through to dark when colorfulness equals 0.05', () => {
    // prd 3.3.3 strict "<"
    const p = photo({ exposure: 0, colorfulness: 0.05 });

    expect(tier2Junk(p, SHARP)).toBe('dark');
  });

  it('ignores zeroShot.accidental', () => {
    // prd 3.3.3: no zero-shot term
    const p = photo({ zeroShot: { travel: 0, screenshot: 0, document: 0, accidental: 1 } });

    expect(tier2Junk(p, SHARP)).toBeNull();
  });

  it('wins over dark and blurry when all would match', () => {
    // prd 3.3 order: 3 before 4 and 5
    const p = photo({ exposure: 0, colorfulness: 0 });

    expect(tier2Junk(p, 0)).toBe('accidental');
  });
});

describe('tier2Junk dark', () => {
  it('flags dark when exposure is just below 0.15', () => {
    // prd 3.3.4
    expect(tier2Junk(photo({ exposure: BELOW(0.15) }), SHARP)).toBe('dark');
  });

  it('does not flag dark when exposure equals 0.15', () => {
    // prd 3.3.4 strict "<"
    expect(tier2Junk(photo({ exposure: 0.15 }), SHARP)).toBeNull();
  });

  it('wins over blurry when both would match', () => {
    // prd 3.3 order: 4 before 5
    expect(tier2Junk(photo({ exposure: 0.12 }), 0)).toBe('dark');
  });
});

describe('tier2Junk blurry', () => {
  const NO_FACES = makeFaces({ boxes: [], count: 0 });

  function soft(tileMax: number | null, faces: ItemFeatures['faces'] = NO_FACES): PhotoItem {
    return photo({ sharpnessTileMax: tileMax, faces });
  }

  it('flags blurry when tileMax is 499 and subjectSharpNorm is 0.04 with no faces', () => {
    // prd 3.15.2: both thresholds hold
    expect(tier2Junk(soft(499), 0.04)).toBe('blurry');
  });

  it('does not flag blurry when tileMax equals 500', () => {
    // prd 3.15.2 strict "<" on BLUR_TILE_MAX_ABS
    expect(tier2Junk(soft(500), 0.04)).toBeNull();
  });

  it('does not flag blurry when subjectSharpNorm equals 0.05 even though tileMax is below 500', () => {
    // prd 3.15.2: both conditions must hold; strict "<" on BLUR_TILE_MAX_REL
    expect(tier2Junk(soft(100), 0.05)).toBeNull();
  });

  it('does not flag blurry when subjectSharpNorm is above 0.05 even though tileMax is below 500', () => {
    // prd 3.15.2: a soft trip — the photo is as sharp as its peers
    expect(tier2Junk(soft(100), 0.5)).toBeNull();
  });

  it('does not flag blurry when tileMax is null', () => {
    // prd 3.15.2: null metric → rule does not fire
    expect(tier2Junk(soft(null), 0.01)).toBeNull();
  });

  it('does not flag blurry when subjectSharpNorm is null', () => {
    // prd 3.15.2: null metric → rule does not fire
    expect(tier2Junk(soft(100), null)).toBeNull();
  });

  it('exempts a photo with a face covering exactly 5% of the frame', () => {
    // prd 3.3.5 face exemption kept by 3.15.2: area ≥ 5% (0.25 × 0.2 = 0.05)
    const p = soft(100, makeFaces({ boxes: [{ x: 0, y: 0, w: 0.25, h: 0.2 }] }));

    expect(tier2Junk(p, 0.01)).toBeNull();
  });

  it('flags blurry when every face is below 5% of the frame', () => {
    // prd 3.3.5, 3.15.2
    const p = soft(
      100,
      makeFaces({
        boxes: [
          { x: 0, y: 0, w: 0.2, h: 0.2 },
          { x: 0.5, y: 0.5, w: 0.25, h: 0.199 },
        ],
      }),
    );

    expect(tier2Junk(p, 0.01)).toBe('blurry');
  });

  it('exempts a photo when any one face is large enough', () => {
    // prd 3.3.5 "no face with box area ≥ 5%"
    const p = soft(
      100,
      makeFaces({
        boxes: [
          { x: 0, y: 0, w: 0.05, h: 0.05 },
          { x: 0.5, y: 0.5, w: 0.3, h: 0.3 },
        ],
      }),
    );

    expect(tier2Junk(p, 0.01)).toBeNull();
  });

  it('flags blurry without exemption when the face model failed', () => {
    // prd 3.2.6: faces null → blurry face-exemption cannot apply
    expect(tier2Junk(soft(100, null), 0.01)).toBe('blurry');
  });
});

describe('tier2Junk missing tier-2 metrics', () => {
  it('fires no rule when tier-2 metrics are null', () => {
    // prd 3.3: rules 3–5 run after tier 2; null is not 0
    const p = photo({
      sharpness: null,
      sharpnessTileMax: null,
      exposure: null,
      colorfulness: null,
      faces: null,
    });

    expect(tier2Junk(p, null)).toBeNull();
  });

  it('does not flag accidental when only colorfulness is null', () => {
    const p = photo({ exposure: 0.12, colorfulness: null });

    expect(tier2Junk(p, SHARP)).toBe('dark');
  });

  it('fires no rule when features are null', () => {
    expect(tier2Junk(makePhoto({ features: null }), null)).toBeNull();
  });
});

describe('classifyJunk', () => {
  it('keeps a good photo', () => {
    expect(classifyJunk(photo(), SHARP)).toEqual({ kind: 'kept' });
  });

  it('prefers screenshot over dark', () => {
    // prd 3.3 order: 1 before 4
    const p = photo({ exposure: 0 }, { format: 'png', device: null });

    expect(classifyJunk(p, SHARP)).toEqual({ kind: 'excluded', reason: 'screenshot' });
  });

  it('returns the tier-2 reason in PRD order', () => {
    // prd 3.3.4
    expect(classifyJunk(photo({ exposure: 0.12 }), 0)).toEqual({
      kind: 'excluded',
      reason: 'dark',
    });
  });

  it('never marks an excluded photo as a suspect', () => {
    // prd 3.3.6: only photos no rule 1–5 excluded
    const p = photo({ zeroShot: zeroShot(0.9), exposure: 0.05, colorfulness: 0.01 });

    expect(classifyJunk(p, SHARP)).toEqual({ kind: 'excluded', reason: 'accidental' });
  });

  it('never marks a screenshot as a suspect', () => {
    // prd 3.3.6
    const p = photo({ zeroShot: zeroShot(0.9) }, { format: 'png', device: null });

    expect(classifyJunk(p, SHARP)).toEqual({ kind: 'excluded', reason: 'screenshot' });
  });

  it('excludes a photo with no sharp region as blurry', () => {
    // prd 3.15.2
    const p = photo({ sharpnessTileMax: 10, faces: null });

    expect(classifyJunk(p, 0.01)).toEqual({ kind: 'excluded', reason: 'blurry' });
  });

  it('marks a kept document photo as a suspect', () => {
    // prd 3.3.6
    expect(classifyJunk(photo({ zeroShot: zeroShot(0.6) }), SHARP)).toEqual({
      kind: 'suspect',
      reason: 'document',
    });
  });

  it('applies only rules 1 and 6 before tier 2', () => {
    // prd 3.3: rule 1 and check 6 need only tier 1
    const p = photo({
      zeroShot: zeroShot(0.7),
      sharpness: null,
      exposure: null,
      colorfulness: null,
      faces: null,
    });

    expect(classifyJunk(p, null)).toEqual({ kind: 'suspect', reason: 'document' });
  });
});
