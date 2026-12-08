import { describe, expect, it } from 'vitest';

import {
  ENHANCE_CONTRAST_MAX,
  ENHANCE_GAMMA_MAX,
  ENHANCE_GAMMA_MIN,
  ENHANCE_NIGHT_GAMMA_MIN,
  ENHANCE_NIGHT_SHADOWS_MAX,
  ENHANCE_SHADOWS_MAX,
  enhanceSlides,
  estimateEnhance,
  estimateWhiteBalance,
  harmonize,
  IDENTITY_COLOR,
  isEnhanceEnabled,
  lumaPercentile,
  lumaStd,
  mapLuma,
  type PhotoItem,
  type SlideColor,
  slideColorSchema,
  solveGamma,
  type Tone,
  TONE_HIST_BINS,
  WB_GAIN_MAX,
  WB_GAIN_MIN,
  withStrength,
} from '../src/index';
import { makeFeatures, makePhoto, makeSlide, makeTone, makeToneAt } from './factories';

/** Luma histogram with `mass` in the bin of each luma (0..1); normalized to sum 1. */
function histOf(entries: ReadonlyArray<readonly [number, number]>): Float32Array {
  const hist = new Float32Array(TONE_HIST_BINS);
  const total = entries.reduce((sum, [, mass]) => sum + mass, 0);
  for (const [luma, mass] of entries) {
    const bin = Math.min(TONE_HIST_BINS - 1, Math.floor(luma * TONE_HIST_BINS));
    hist[bin] = (hist[bin] ?? 0) + mass / total;
  }
  return hist;
}

/** A photo whose median luma is `median`, with 1% pure black and 1% pure white. */
const toneAt = makeToneAt;

/** Identity curve with the given gamma (levels 0..1). */
function withGamma(gamma: number): SlideColor {
  return { ...IDENTITY_COLOR, gamma };
}

/** Median luma after the tone curve of `color` (`L(P50)`). */
function predictedMedian(tone: Tone, color: SlideColor): number {
  return mapLuma(lumaPercentile(tone.lumaHist, 0.5) ?? 0, color);
}

/** Temperature `ln(r/b)` of the white-balanced midMean. */
function temperature(tone: Tone, color: SlideColor): number {
  return Math.log((tone.midMean[0] * color.wbGain[0]) / (tone.midMean[2] * color.wbGain[2]));
}

const UNIFORM = makeTone().lumaHist;

describe('lumaPercentile', () => {
  // prd 3.20.3: linear interpolation inside bins
  it('interpolates inside bins of a uniform histogram', () => {
    expect(lumaPercentile(UNIFORM, 0.5)).toBeCloseTo(0.5, 6);
    expect(lumaPercentile(UNIFORM, 0.1)).toBeCloseTo(0.1, 6);
    expect(lumaPercentile(UNIFORM, 0.005)).toBeCloseTo(0.005, 6);
  });

  // prd 3.20.3
  it('stays inside the only occupied bin', () => {
    const hist = histOf([[10.5 / 64, 1]]);

    expect(lumaPercentile(hist, 0)).toBeCloseTo(10 / 64, 9);
    expect(lumaPercentile(hist, 0.5)).toBeCloseTo(10.5 / 64, 9);
    expect(lumaPercentile(hist, 1)).toBeCloseTo(11 / 64, 9);
  });

  it('returns null when the histogram has no mass', () => {
    expect(lumaPercentile(new Float32Array(TONE_HIST_BINS), 0.5)).toBeNull();
  });
});

describe('mapLuma', () => {
  // prd 3.20.3: L(x) = levels, then gamma
  it('applies levels then gamma and clamps to 0..1', () => {
    const curve = { black: 0.1, white: 0.9, gamma: 2 };

    expect(mapLuma(0.5, curve)).toBeCloseTo(0.25, 9);
    expect(mapLuma(0.05, curve)).toBe(0);
    expect(mapLuma(0.95, curve)).toBe(1);
  });
});

describe('lumaStd', () => {
  // prd 3.20.3.6: std from bin centers after the tone curve
  it('is zero for one bin and ≈ 1/√12 for a uniform histogram', () => {
    expect(lumaStd(histOf([[0.4, 1]]), IDENTITY_COLOR)).toBeCloseTo(0, 9);
    expect(lumaStd(UNIFORM, IDENTITY_COLOR)).toBeCloseTo(Math.sqrt(1 / 12), 3);
  });

  // prd 3.20.3.6
  it('shrinks when the levels compress the range', () => {
    const stretched = lumaStd(UNIFORM, { black: 0.3, white: 0.7, gamma: 1 });

    expect(stretched).toBeGreaterThan(lumaStd(UNIFORM, IDENTITY_COLOR));
  });
});

describe('estimateWhiteBalance', () => {
  // prd 3.20.3.1
  it('keeps unit gains for a neutral midMean', () => {
    expect(estimateWhiteBalance([0.5, 0.5, 0.5])).toEqual([1, 1, 1]);
  });

  // prd 3.20.3.1: k = 0.6
  it('applies 60% of the gray-world gain for a cool cast', () => {
    const [r, g, b] = estimateWhiteBalance([0.45, 0.5, 0.55]);

    expect(r).toBeCloseTo(1 + 0.6 * (0.5 / 0.45 - 1), 9);
    expect(g).toBeCloseTo(1, 9);
    expect(b).toBeCloseTo(1 + 0.6 * (0.5 / 0.55 - 1), 9);
  });

  // prd 3.20.3.1: warm scene r/b > 1.4 → k = 0.25
  it('applies 25% of the gain when the scene is warm', () => {
    const [r, , b] = estimateWhiteBalance([0.6, 0.5, 0.4]);

    expect(r).toBeCloseTo(1 + 0.25 * (0.5 / 0.6 - 1), 9);
    expect(b).toBeCloseTo(1 + 0.25 * (0.5 / 0.4 - 1), 9);
  });

  // prd 3.20.3.1: the ratio must exceed 1.4
  it('uses k = 0.6 when r/b is exactly 1.4', () => {
    const gray = (0.7 + 0.5 + 0.5) / 3;

    expect(estimateWhiteBalance([0.7, 0.5, 0.5])[0]).toBeCloseTo(1 + 0.6 * (gray / 0.7 - 1), 9);
  });

  // prd 3.20.3.1: clamp [0.85, 1.15]
  it('clamps the gains when the cast is strong', () => {
    const [r, , b] = estimateWhiteBalance([0.2, 0.5, 0.9]);

    expect(r).toBe(WB_GAIN_MAX);
    expect(b).toBe(WB_GAIN_MIN);
  });

  // prd 3.20.3.1: zero guards
  it('returns unit gains for a black midMean and clamps a zero channel', () => {
    expect(estimateWhiteBalance([0, 0, 0])).toEqual([1, 1, 1]);
    expect(estimateWhiteBalance([0.5, 0.5, 0])[2]).toBe(WB_GAIN_MAX);
  });
});

describe('solveGamma', () => {
  // prd 3.20.3.3
  it('maps the normalized median to the target and clamps to [0.7, 1.4]', () => {
    expect(0.4 ** solveGamma(0.4, 0.46, false)).toBeCloseTo(0.46, 9);
    expect(solveGamma(0.1, 0.46, false)).toBe(ENHANCE_GAMMA_MIN);
    expect(solveGamma(0.9, 0.46, false)).toBe(ENHANCE_GAMMA_MAX);
  });

  // prd 3.20.3.3: degenerate medians
  it('returns the clamp ends when the median sits at 0 or 1', () => {
    expect(solveGamma(0, 0.46, false)).toBe(ENHANCE_GAMMA_MIN);
    expect(solveGamma(1, 0.46, false)).toBe(ENHANCE_GAMMA_MAX);
  });

  // prd 3.20.3.3: night guard
  it('keeps gamma ≥ 0.85 for a night shot', () => {
    expect(solveGamma(0.1, 0.46, true)).toBe(ENHANCE_NIGHT_GAMMA_MIN);
    expect(solveGamma(0.9, 0.46, true)).toBe(ENHANCE_GAMMA_MAX);
  });
});

describe('estimateEnhance', () => {
  // prd 3.20.1, prd 3.20.3
  it('returns the identity when there is no tone or no histogram mass', () => {
    const empty = makeTone({ lumaHist: new Float32Array(TONE_HIST_BINS) });

    expect(estimateEnhance(null, 0.5)).toBe(IDENTITY_COLOR);
    expect(estimateEnhance(empty, 0.5)).toBe(IDENTITY_COLOR);
  });

  // prd 3.20.3.2
  it('takes levels from P0.5 and P99.5 for a full-range photo', () => {
    const color = estimateEnhance(makeTone(), 0.5);

    expect(color.black).toBeCloseTo(0.005, 6);
    expect(color.white).toBeCloseTo(0.995, 6);
  });

  // prd 3.20.3.2: fog is not stretched to the full range
  it('limits levels to black ≤ 0.08 and white ≥ 0.85 for a low-contrast photo', () => {
    const fog = makeTone({
      lumaHist: histOf([
        [0.3, 1],
        [0.5, 1],
        [0.7, 1],
      ]),
    });

    const color = estimateEnhance(fog, 0.5);

    expect(color.black).toBe(0.08);
    expect(color.white).toBe(0.85);
  });

  // prd 3.20.3.3
  it('solves gamma so that the median lands on 0.46', () => {
    const color = estimateEnhance(toneAt(0.4), 0.5);

    expect(color.gamma).toBeGreaterThan(ENHANCE_GAMMA_MIN);
    expect(color.gamma).toBeLessThan(1);
    expect(color.pivot).toBeCloseTo(0.46, 6);
  });

  // prd 3.20.3.3
  it('clamps gamma for very dark and very bright medians', () => {
    expect(estimateEnhance(toneAt(0.2), 0.5).gamma).toBe(ENHANCE_GAMMA_MIN);
    expect(estimateEnhance(toneAt(0.85), 0.5).gamma).toBe(ENHANCE_GAMMA_MAX);
  });

  // prd 3.20.3.3: night guard P50 < 0.12 → gamma ≥ 0.85, shadows ≤ 0.25
  it('keeps a night shot dark', () => {
    const color = estimateEnhance(toneAt(0.02), 0.5);

    expect(color.gamma).toBe(ENHANCE_NIGHT_GAMMA_MIN);
    expect(color.shadows).toBe(ENHANCE_NIGHT_SHADOWS_MAX);
  });

  // prd 3.20.3.4
  it('lifts shadows from L(P10) and clamps them to 0.5', () => {
    const deepShadows = makeTone({
      lumaHist: histOf([
        [0, 0.3],
        [0.6, 0.7],
      ]),
    });

    expect(estimateEnhance(deepShadows, 0.5).shadows).toBe(ENHANCE_SHADOWS_MAX);
  });

  // prd 3.20.3.4
  it('follows the shadows formula for a moderately dark P10', () => {
    const tone = makeTone({
      lumaHist: histOf([
        [0.13, 0.2],
        [0.5, 0.8],
      ]),
    });

    const color = estimateEnhance(tone, 0.5);

    const l10 = mapLuma(lumaPercentile(tone.lumaHist, 0.1) ?? 0, color);
    expect(color.shadows).toBeCloseTo((0.6 * (0.15 - l10)) / 0.15, 9);
    expect(color.shadows).toBeGreaterThan(0);
  });

  // prd 3.20.3.5
  it('recovers highlights from L(P97) and leaves mid-tone photos alone', () => {
    const blown = makeTone({
      lumaHist: histOf([
        [0, 0.01],
        [0.4, 0.5],
        [1, 0.49],
      ]),
    });

    const color = estimateEnhance(blown, 0.5);

    const l97 = mapLuma(lumaPercentile(blown.lumaHist, 0.97) ?? 0, color);
    expect(color.highlights).toBeCloseTo((0.5 * (l97 - 0.9)) / 0.1, 9);
    expect(color.highlights).toBeGreaterThan(0);
    expect(estimateEnhance(toneAt(0.4), 0.5).highlights).toBe(0);
  });

  // prd 3.20.3.6
  it('adds contrast from the luma std after levels and gamma, clamped to 0.35', () => {
    const flat = makeTone({ lumaHist: histOf([[0.4, 1]]) });
    const mild = makeTone({
      lumaHist: histOf([
        [0.3, 1],
        [0.5, 1],
        [0.65, 1],
      ]),
    });

    const mildColor = estimateEnhance(mild, 0.5);

    expect(estimateEnhance(flat, 0.5).contrast).toBe(ENHANCE_CONTRAST_MAX);
    expect(estimateEnhance(makeTone(), 0.5).contrast).toBe(0);
    expect(mildColor.contrast).toBeCloseTo(
      (0.5 * (0.22 - lumaStd(mild.lumaHist, mildColor))) / 0.22,
      9,
    );
  });

  // prd 3.20.3.6: pivot = L(P50)
  it('puts the pivot at the median after levels and gamma', () => {
    const tone = toneAt(0.2);

    const color = estimateEnhance(tone, 0.5);

    expect(color.pivot).toBeCloseTo(predictedMedian(tone, color), 9);
  });

  // prd 3.20.3.7
  it.each([
    [0, 0.24],
    [0.1, 0.16],
    [0.3, 0],
    [0.8, 0],
    [null, 0],
  ])('sets vibrance %s → %s', (colorfulness, vibrance) => {
    expect(estimateEnhance(makeTone(), colorfulness).vibrance).toBeCloseTo(vibrance, 9);
  });

  // prd 3.20.2
  it('produces schema-valid colors for extreme tones', () => {
    const tones = [
      toneAt(0),
      toneAt(0.02),
      toneAt(0.5, [0.9, 0.1, 0.01]),
      toneAt(0.99, [0, 0, 0]),
      makeTone({ lumaHist: histOf([[1, 1]]) }),
    ];

    for (const tone of tones) {
      expect(slideColorSchema.safeParse(estimateEnhance(tone, 0)).success).toBe(true);
    }
  });

  // reels-conventions §2: pure
  it('is deterministic', () => {
    const tone = toneAt(0.33, [0.55, 0.5, 0.42]);

    expect(estimateEnhance(tone, 0.2)).toEqual(estimateEnhance(tone, 0.2));
  });
});

describe('harmonize', () => {
  // prd 3.20.4: median luma moves halfway to the carousel median
  it('re-solves gamma so each median moves halfway to the median target', () => {
    const tones = [toneAt(0.3), toneAt(0.6)];
    const slides = tones.map((tone) => ({ tone, color: withGamma(1) }));

    const colors = harmonize(slides);

    const target =
      (predictedMedian(tones[0] as Tone, IDENTITY_COLOR) +
        predictedMedian(tones[1] as Tone, IDENTITY_COLOR)) /
      2;
    tones.forEach((tone, i) => {
      const before = predictedMedian(tone, IDENTITY_COLOR);
      const after = predictedMedian(tone, colors[i] as SlideColor);
      expect(after).toBeCloseTo(before + 0.5 * (target - before), 6);
      expect(colors[i]?.pivot).toBeCloseTo(after, 9);
    });
  });

  // prd 3.20.4: temperature moves halfway, split between r and b
  it('moves the temperature halfway to the median temperature', () => {
    const tones = [toneAt(0.46, [0.6, 0.5, 0.45]), toneAt(0.46, [0.45, 0.5, 0.6])];
    const slides = tones.map((tone) => ({ tone, color: IDENTITY_COLOR }));

    const colors = harmonize(slides);

    const t = tones.map((tone) => temperature(tone, IDENTITY_COLOR));
    const target = ((t[0] ?? 0) + (t[1] ?? 0)) / 2;
    tones.forEach((tone, i) => {
      const color = colors[i] as SlideColor;
      const ti = t[i] ?? 0;
      // 1e-6 epsilon guard inside ln(r/b)
      expect(temperature(tone, color)).toBeCloseTo(ti + 0.5 * (target - ti), 5);
      expect(color.wbGain[0] * color.wbGain[2]).toBeCloseTo(1, 9);
      expect(color.wbGain[1]).toBe(1);
    });
  });

  // prd 3.20.4: clamp [0.85, 1.15]
  it('clamps the harmonized white balance', () => {
    const slides = [
      {
        tone: toneAt(0.46, [0.9, 0.5, 0.05]),
        color: { ...IDENTITY_COLOR, wbGain: [0.86, 1, 1.14] as const },
      },
      {
        tone: toneAt(0.46, [0.05, 0.5, 0.9]),
        color: { ...IDENTITY_COLOR, wbGain: [1.14, 1, 0.86] as const },
      },
    ];

    const [warm, cool] = harmonize(slides);

    expect(warm?.wbGain).toEqual([WB_GAIN_MIN, 1, WB_GAIN_MAX]);
    expect(cool?.wbGain).toEqual([WB_GAIN_MAX, 1, WB_GAIN_MIN]);
  });

  // prd 3.20.4 (implementation guard): t_i clamped to ±ln 4
  it('clamps the temperature of a saturated subject before the shift', () => {
    const warm = { tone: toneAt(0.46, [0.6, 0.5, 0.2]), color: IDENTITY_COLOR };
    const slides = [{ tone: toneAt(0.46, [0.9, 0.3, 0]), color: IDENTITY_COLOR }, warm, warm];

    const [red] = harmonize(slides);

    // t* = ln 3; the red slide counts as ln 4 (unclamped ≈ ln 9e5 would hit both WB clamps)
    const shift = Math.exp((0.5 * (Math.log(3) - Math.log(4))) / 2);
    expect(red?.wbGain[0]).toBeCloseTo(shift, 5); // 1e-6 epsilon inside ln(r/b)
    expect(red?.wbGain[2]).toBeCloseTo(1 / shift, 5);
  });

  // prd 3.20.4: a flatter slide gets more contrast
  it('raises contrast of a slide below the median std', () => {
    const flat = makeTone({ lumaHist: histOf([[0.45, 1]]) });
    const slides = [
      { tone: flat, color: IDENTITY_COLOR },
      { tone: makeTone(), color: { ...IDENTITY_COLOR, contrast: 0.2 } },
      { tone: makeTone(), color: { ...IDENTITY_COLOR, contrast: 0.1 } },
    ];

    const [flatColor, fullColor, lowColor] = harmonize(slides);

    const flatStd = lumaStd(flat.lumaHist, IDENTITY_COLOR);
    const fullStd = lumaStd(UNIFORM, IDENTITY_COLOR);
    // std* = median of [flat, full, full] = full: the full slides sit on the target
    expect(flatColor?.contrast).toBeCloseTo((0.25 * (fullStd - flatStd)) / 0.22, 9);
    expect(fullColor?.contrast).toBeCloseTo(0.2, 9);
    expect(lowColor?.contrast).toBeCloseTo(0.1, 9);
  });

  // prd 3.20.4: a punchier slide loses contrast, clamped at 0
  it('lowers contrast of a slide above the median std and clamps at 0', () => {
    const flat = { tone: makeTone({ lumaHist: histOf([[0.45, 1]]) }), color: IDENTITY_COLOR };
    const slides = [
      flat,
      flat,
      flat,
      { tone: makeTone(), color: { ...IDENTITY_COLOR, contrast: 0.35 } },
      { tone: makeTone(), color: { ...IDENTITY_COLOR, contrast: 0.05 } },
    ];

    const out = harmonize(slides);

    const fullStd = lumaStd(UNIFORM, IDENTITY_COLOR);
    // std* = the flat std (0)
    expect(out[3]?.contrast).toBeCloseTo(0.35 - (0.25 * fullStd) / 0.22, 9);
    expect(out[4]?.contrast).toBe(0);
  });

  // prd 3.20.4: contrast clamp
  it('clamps the harmonized contrast to 0.35', () => {
    const flat = makeTone({ lumaHist: histOf([[0.45, 1]]) });
    const slides = [
      { tone: flat, color: { ...IDENTITY_COLOR, contrast: 0.34 } },
      { tone: makeTone(), color: IDENTITY_COLOR },
    ];

    expect(harmonize(slides)[0]?.contrast).toBe(ENHANCE_CONTRAST_MAX);
  });

  // prd 3.20.4: the median slide of an odd carousel does not move
  it('leaves the slide at the median of every target unchanged', () => {
    const color = estimateEnhance(toneAt(0.4, [0.5, 0.5, 0.5]), 0.3);
    const slides = [
      { tone: toneAt(0.4, [0.5, 0.5, 0.5]), color },
      { tone: toneAt(0.2, [0.6, 0.5, 0.4]), color: withGamma(1) },
      { tone: toneAt(0.7, [0.4, 0.5, 0.6]), color: withGamma(1.2) },
    ];

    const out = harmonize(slides);

    expect(out[0]?.gamma).toBeCloseTo(color.gamma, 9);
    expect(out[0]?.wbGain[0]).toBeCloseTo(1, 9);
  });

  // prd 3.20.4: night guard keeps applying
  it('keeps gamma ≥ 0.85 for a night slide pulled toward a bright carousel', () => {
    const slides = [
      { tone: toneAt(0.05), color: withGamma(1) },
      { tone: toneAt(0.8), color: withGamma(1) },
    ];

    expect(harmonize(slides)[0]?.gamma).toBeGreaterThanOrEqual(ENHANCE_NIGHT_GAMMA_MIN);
  });

  // prd 3.20.4: ≥ 2 slides
  it('returns the colors unchanged for a one-slide carousel', () => {
    const color = estimateEnhance(toneAt(0.3, [0.6, 0.5, 0.4]), 0.1);

    expect(harmonize([{ tone: toneAt(0.3, [0.6, 0.5, 0.4]), color }])).toEqual([color]);
  });

  // prd 3.20.4: photos without tone keep the identity and are not counted
  it('ignores slides without tone in the targets', () => {
    const low = { tone: toneAt(0.3), color: withGamma(1) };
    const high = { tone: toneAt(0.6), color: withGamma(1) };
    const untoned = { tone: null, color: IDENTITY_COLOR };

    const withUntoned = harmonize([low, untoned, high]);

    expect(withUntoned[1]).toBe(IDENTITY_COLOR);
    expect([withUntoned[0], withUntoned[2]]).toEqual(harmonize([low, high]));
    expect(harmonize([low, untoned])).toEqual([withGamma(1), IDENTITY_COLOR]);
  });
});

describe('withStrength', () => {
  const full: SlideColor = {
    wbGain: [1.1, 1, 0.9],
    black: 0.06,
    white: 0.9,
    gamma: 0.8,
    shadows: 0.4,
    highlights: 0.2,
    contrast: 0.3,
    pivot: 0.42,
    vibrance: 0.2,
  };

  // prd 3.20.5
  it('returns the color unchanged at strength 1', () => {
    expect(withStrength(full, 1)).toEqual(full);
  });

  // prd 3.20.5
  it('interpolates every parameter toward identity and keeps the pivot', () => {
    const half = withStrength(full, 0.5);

    expect(half.wbGain[0]).toBeCloseTo(1.05, 9);
    expect(half.wbGain[2]).toBeCloseTo(0.95, 9);
    expect(half.black).toBeCloseTo(0.03, 9);
    expect(half.white).toBeCloseTo(0.95, 9);
    expect(half.gamma).toBeCloseTo(0.9, 9);
    expect(half.shadows).toBeCloseTo(0.2, 9);
    expect(half.highlights).toBeCloseTo(0.1, 9);
    expect(half.contrast).toBeCloseTo(0.15, 9);
    expect(half.vibrance).toBeCloseTo(0.1, 9);
    expect(half.pivot).toBe(0.42);
  });

  // prd 3.20.5
  it('gives the identity (pivot aside) at strength 0', () => {
    expect(withStrength(full, 0)).toEqual({ ...IDENTITY_COLOR, pivot: 0.42 });
  });

  // prd 3.20.2: interpolated values stay schema-valid on the bounds
  it('keeps bound values inside the schema ranges', () => {
    const bounds: SlideColor = { ...full, wbGain: [0.85, 1.15, 0.85], white: 0.85, gamma: 0.7 };

    for (const s of [0.1, 0.3, 0.7, 0.9, 1]) {
      expect(slideColorSchema.safeParse(withStrength(bounds, s)).success).toBe(true);
    }
  });
});

describe('isEnhanceEnabled', () => {
  // prd 3.20.5: items[id] ?? carousels[key] ?? enabled ?? true
  it.each([
    [undefined, true],
    [{}, true],
    [{ enabled: false }, false],
    [{ enabled: false, carousels: { c1: true } }, true],
    [{ enabled: true, carousels: { c1: false } }, false],
    [{ carousels: { c1: false }, items: { a: true } }, true],
    [{ enabled: true, items: { a: false } }, false],
    [{ enabled: false, carousels: { other: true }, items: { b: true } }, false],
  ] as const)('resolves %j to %s for item a of carousel c1', (enhance, expected) => {
    expect(isEnhanceEnabled(enhance, 'c1', 'a')).toBe(expected);
  });
});

describe('enhanceSlides', () => {
  function photo(id: string, tone: Tone | null, colorfulness = 0.2): PhotoItem {
    return makePhoto({ id, features: makeFeatures({ tone, colorfulness }) });
  }
  const photos = new Map(
    [
      photo('a', toneAt(0.2, [0.6, 0.5, 0.4])),
      photo('b', toneAt(0.7, [0.45, 0.5, 0.55])),
      photo('c', null),
    ].map((p) => [p.id, p]),
  );
  const slides = ['a', 'b', 'c'].map((id) => makeSlide(id));

  function harmonized(): SlideColor[] {
    return harmonize(
      ['a', 'b', 'c'].map((id) => {
        const p = photos.get(id);
        const tone = p?.features?.tone ?? null;
        return { tone, color: estimateEnhance(tone, 0.2) };
      }),
    );
  }

  // prd 3.20.3–3.20.4: defaults = estimate + harmonization at full strength
  it('applies the harmonized estimate at full strength by default', () => {
    const out = enhanceSlides(slides, 'c1', photos, undefined);

    expect(out.map((s) => s.color)).toEqual(harmonized());
    expect(out[2]?.color).toEqual(IDENTITY_COLOR);
  });

  // prd 3.20.5: off → identity, precedence item > carousel > trip
  it('gives the identity to switched-off slides', () => {
    const out = enhanceSlides(slides, 'c1', photos, { enabled: false, items: { b: true } });

    expect(out[0]?.color).toBe(IDENTITY_COLOR);
    expect(out[1]?.color).toEqual(harmonized()[1]);
  });

  // prd 3.20.5
  it('scales the harmonized colors by the strength', () => {
    const out = enhanceSlides(slides, 'c1', photos, { strength: 0.3 });

    expect(out[0]?.color).toEqual(withStrength(harmonized()[0] as SlideColor, 0.3));
  });

  // prd 3.20.5: the slides' current colors are ignored; a missing photo gets the identity
  it('recomputes from the photos and keeps framing', () => {
    const tinted = slides.map((s) => ({ ...s, color: withGamma(1.3) }));
    const missing = makeSlide('zzz');

    const out = enhanceSlides([...tinted, missing], 'c1', photos, undefined);

    expect(out.slice(0, 3).map((s) => s.color)).toEqual(harmonized());
    expect(out[3]?.color).toEqual(IDENTITY_COLOR);
    expect(out[0]?.crop).toEqual(slides[0]?.crop);
  });
});
