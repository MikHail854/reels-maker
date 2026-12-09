import { describe, expect, it } from 'vitest';

import {
  applyOverrides,
  buildPlan,
  buildSlide,
  cropWindow,
  formatAspect,
  frameForFormat,
  frameSlide,
  frameSlideAs,
  FULL_FRAME,
  type MediaItem,
  parseTripPlan,
  parseTripSettings,
  type PlanOverrides,
  type Rect,
  SLIDE_ASPECT,
  SLIDE_FORMATS,
  type SlideFormat,
  type TripPlan,
  WIDE_MIN_ASPECT,
  wideMinAspect,
} from '../src/index';
import {
  BASE_TIME_MS,
  makeDistinctPhotos,
  makeFaces,
  makeOverrides,
  makePhoto,
  makePlan,
} from './factories';

const DAY_MS = 86_400_000;

function faces(...boxes: Rect[]) {
  return makeFaces({ boxes });
}

function build(
  items: ReadonlyArray<MediaItem>,
  format: SlideFormat | undefined,
  o = makeOverrides(),
) {
  return buildPlan({
    items,
    preExcluded: [],
    undated: [],
    settings:
      format === undefined
        ? { carouselSize: 3, look: 'natural', seed: 5 }
        : {
            carouselSize: 3,
            look: 'natural',
            seed: 5,
            format,
          },
    geo: null,
    fallbackOffsetMin: 0,
    overrides: o,
  });
}

/** Two days of 6 distinct 4000×3000 photos (two chapters with carousels of 3, summary). */
function tripItems(): MediaItem[] {
  return [
    ...makeDistinctPhotos(6, BASE_TIME_MS),
    ...makeDistinctPhotos(6, BASE_TIME_MS + DAY_MS, {}, 6),
  ];
}

function allSlides(plan: TripPlan) {
  return [
    ...plan.chapters.flatMap((c) => c.carousel?.slides ?? []),
    ...(plan.summary?.carousel.slides ?? []),
  ];
}

function firstCarousel(plan: TripPlan) {
  const chapter = plan.chapters[0];
  if (chapter?.carousel == null) throw new Error('fixture: chapter 1 has no carousel');
  return { chapter, carousel: chapter.carousel };
}

describe('formatAspect', () => {
  // prd 3.22.3
  it('returns the w/h aspect of the fixed formats', () => {
    expect(formatAspect('4:5')).toBe(0.8);
    expect(formatAspect('3:4')).toBe(0.75);
    expect(formatAspect('1:1')).toBe(1);
  });

  // prd 3.22.3
  it('returns null when the format is original', () => {
    expect(formatAspect('original')).toBeNull();
  });

  // prd 3.22.3: 4:5 keeps the constant of prd 3.8.1
  it('equals SLIDE_ASPECT when the format is 4:5', () => {
    expect(formatAspect('4:5')).toBe(SLIDE_ASPECT);
  });
});

describe('TripSettings.format', () => {
  // prd 3.22.3
  it('defaults to 4:5 when the format is not given', () => {
    expect(parseTripSettings({ seed: 1 }).format).toBe('4:5');
  });

  // prd 3.22.3
  it('accepts every slide format', () => {
    for (const format of SLIDE_FORMATS) {
      expect(parseTripSettings({ seed: 1, format }).format).toBe(format);
    }
  });

  // prd 3.22.3: no 16:9 / 9:16
  it('rejects a format outside the list with E_INTERNAL', () => {
    expect(() => parseTripSettings({ seed: 1, format: '16:9' })).toThrow(
      expect.objectContaining({ code: 'E_INTERNAL' }),
    );
  });
});

describe('TripPlan.format', () => {
  // prd 3.22.3
  it('parses a plan for every slide format', () => {
    for (const format of SLIDE_FORMATS) {
      expect(parseTripPlan(makePlan({ format })).format).toBe(format);
    }
  });

  // prd 3.22.3
  it('rejects a plan without a format', () => {
    const { format: _omit, ...plan } = makePlan();

    expect(() => parseTripPlan(plan)).toThrow(expect.objectContaining({ code: 'E_INTERNAL' }));
  });
});

describe('wideMinAspect', () => {
  // prd 3.22.3: same source-to-slide ratio as 1.5 / 0.8
  it('keeps the 4:5 threshold bit-identical and scales it for other formats', () => {
    expect(wideMinAspect(SLIDE_ASPECT)).toBe(WIDE_MIN_ASPECT);
    expect(wideMinAspect(1)).toBeCloseTo(1.875, 12);
    expect(wideMinAspect(0.75)).toBeCloseTo(1.40625, 12);
  });
});

describe('frameSlide — 3:4', () => {
  // prd 3.22.3, prd 3.8.2
  it('crops full width at h = a / 0.75 when the source is taller than 3:4', () => {
    const framing = frameSlide({ width: 3000, height: 6000, faces: null }, 0.75);

    expect(framing.mode).toBe('crop');
    expect(framing.crop.w).toBe(1);
    expect(framing.crop.h).toBeCloseTo(0.5 / 0.75);
    expect(framing.crop.y + framing.crop.h / 2).toBeCloseTo(0.4);
  });

  // prd 3.22.3: 4:5 source is wider than 3:4
  it('crops full height at w = 0.75 / a when the source is 4:5', () => {
    const framing = frameSlide({ width: 4000, height: 5000, faces: null }, 0.75);

    expect(framing.mode).toBe('crop');
    expect(framing.crop.h).toBe(1);
    expect(framing.crop.w).toBeCloseTo(0.9375);
    expect(framing.crop.x).toBeCloseTo(0.03125);
  });

  // prd 3.22.3, prd 3.8.4: 1.45 ≥ 1.40625 is wide on 3:4 (but not on 4:5)
  it('fits a source of aspect 1.45 without faces', () => {
    const source = { width: 1450, height: 1000, faces: null };

    expect(frameSlide(source, 0.75)).toEqual({ mode: 'fit', crop: FULL_FRAME });
    expect(frameSlide(source).mode).toBe('crop');
  });
});

describe('frameSlide — 1:1', () => {
  // prd 3.22.3: a square source fills a square slide
  it('crops the full frame when the source is square', () => {
    expect(frameSlide({ width: 3000, height: 3000, faces: null }, 1)).toEqual({
      mode: 'crop',
      crop: FULL_FRAME,
    });
  });

  // prd 3.22.3, prd 3.8.2
  it('crops full width at h = a when the source is 4:5', () => {
    const framing = frameSlide({ width: 4000, height: 5000, faces: null }, 1);

    expect(framing.mode).toBe('crop');
    expect(framing.crop.w).toBe(1);
    expect(framing.crop.h).toBeCloseTo(0.8);
  });

  // prd 3.22.3, prd 3.8.3: 1.6 < 1.875 is mid-range on 1:1 (but wide on 4:5)
  it('crops full height around the center when the source aspect is 1.6', () => {
    const source = { width: 1600, height: 1000, faces: null };

    const framing = frameSlide(source, 1);

    expect(framing.mode).toBe('crop');
    expect(framing.crop.h).toBe(1);
    expect(framing.crop.w).toBeCloseTo(0.625);
    expect(framing.crop.x).toBeCloseTo(0.1875);
    expect(frameSlide(source).mode).toBe('fit');
  });

  // prd 3.22.3, prd 3.8.3
  it('fits a mid-range source when the faces with margin do not fit the window', () => {
    const framing = frameSlide(
      {
        width: 1600,
        height: 1000,
        faces: faces({ x: 0.05, y: 0.4, w: 0.1, h: 0.1 }, { x: 0.85, y: 0.4, w: 0.1, h: 0.1 }),
      },
      1,
    );

    expect(framing).toEqual({ mode: 'fit', crop: FULL_FRAME });
  });

  // prd 3.22.3, prd 3.8.4: a ≥ 1.875
  it('fits a source of aspect 2 without faces', () => {
    expect(frameSlide({ width: 2000, height: 1000, faces: null }, 1)).toEqual({
      mode: 'fit',
      crop: FULL_FRAME,
    });
  });

  // prd 3.22.3, prd 3.8.4
  it('crops a wide source around the faces when they fit the window', () => {
    const framing = frameSlide(
      { width: 2000, height: 1000, faces: faces({ x: 0.7, y: 0.3, w: 0.1, h: 0.2 }) },
      1,
    );

    expect(framing.mode).toBe('crop');
    expect(framing.crop.w).toBeCloseTo(0.5);
    expect(framing.crop.x + framing.crop.w / 2).toBeCloseTo(0.75);
  });
});

describe('frameSlideAs / cropWindow with a slide aspect', () => {
  // prd 3.22.3, prd 3.11.2
  it('forces a crop window of the format aspect when the mode is crop', () => {
    const source = { width: 3000, height: 1000, faces: null };

    const framing = frameSlideAs(source, 'crop', 1);

    expect(framing.mode).toBe('crop');
    expect(framing.crop).toEqual(cropWindow(source, 1));
    expect(framing.crop.w).toBeCloseTo(1 / 3);
  });
});

describe('frameForFormat', () => {
  const wide = { width: 4000, height: 1000, faces: null };

  // prd 3.22.3
  it('frames fixed formats at their aspect', () => {
    expect(frameForFormat(wide, '4:5')).toEqual(frameSlide(wide, 0.8));
    expect(frameForFormat(wide, '3:4')).toEqual(frameSlide(wide, 0.75));
    expect(frameForFormat(wide, '1:1')).toEqual(frameSlide(wide, 1));
    expect(frameForFormat(wide, '1:1', 'crop')).toEqual(frameSlideAs(wide, 'crop', 1));
  });

  // prd 3.22.3: original = full frame as crop, no blurred background
  it('returns the full frame as crop when the format is original', () => {
    expect(frameForFormat(wide, 'original')).toEqual({ mode: 'crop', crop: FULL_FRAME });
    expect(frameForFormat({ width: 1000, height: 4000, faces: null }, 'original')).toEqual({
      mode: 'crop',
      crop: FULL_FRAME,
    });
  });

  // prd 3.22.3: modes are ignored for original
  it('ignores a forced mode when the format is original', () => {
    expect(frameForFormat(wide, 'original', 'fit')).toEqual({ mode: 'crop', crop: FULL_FRAME });
  });
});

describe('buildSlide with a format', () => {
  // prd 3.22.3
  it('frames a 4000×3000 photo for the given format', () => {
    const photo = makePhoto({ width: 4000, height: 3000 });

    expect(buildSlide(photo).crop.w).toBeCloseTo(0.6);
    expect(buildSlide(photo, { format: '3:4' }).crop.w).toBeCloseTo(0.5625);
    expect(buildSlide(photo, { format: '1:1' }).crop.w).toBeCloseTo(0.75);
    expect(buildSlide(photo, { format: 'original' })).toMatchObject({
      mode: 'crop',
      crop: FULL_FRAME,
    });
  });
});

describe('buildPlan — format', () => {
  // prd 3.22.3
  it('echoes 4:5 when the settings have no format', () => {
    expect(build(tripItems(), undefined).format).toBe('4:5');
  });

  // prd 3.22.3: 4:5 is the old behaviour
  it('builds the same plan for an explicit 4:5 as without a format', () => {
    const items = tripItems();

    expect(build(items, '4:5')).toEqual(build(items, undefined));
  });

  // prd 3.22.3
  it('frames every slide for 1:1 and echoes the format', () => {
    const plan = build(tripItems(), '1:1');

    expect(plan.format).toBe('1:1');
    expect(allSlides(plan).length).toBeGreaterThan(0);
    for (const slide of allSlides(plan)) {
      expect(slide.mode).toBe('crop');
      expect(slide.crop.w).toBeCloseTo(0.75);
    }
  });

  // prd 3.22.3
  it('makes every slide the full frame as crop when the format is original', () => {
    const plan = build(tripItems(), 'original');

    expect(plan.format).toBe('original');
    expect(allSlides(plan).length).toBeGreaterThan(0);
    for (const slide of allSlides(plan)) {
      expect(slide.mode).toBe('crop');
      expect(slide.crop).toEqual(FULL_FRAME);
    }
  });

  // prd 3.22.3: a format change rebuilds the plan; the selection does not depend on it
  it('selects the same slides whatever the format', () => {
    const items = tripItems();
    const ids = (plan: TripPlan) => allSlides(plan).map((s) => s.itemId);

    expect(ids(build(items, 'original'))).toEqual(ids(build(items, '4:5')));
    expect(ids(build(items, '3:4'))).toEqual(ids(build(items, '4:5')));
  });
});

describe('applyOverrides — format', () => {
  function apply(format: SlideFormat, edit: (plan: TripPlan) => PlanOverrides) {
    const items = tripItems();
    const plan = build(items, format);
    return { plan, applied: applyOverrides(plan, edit(plan), items).plan };
  }

  function modesOverride(plan: TripPlan): PlanOverrides {
    const { chapter, carousel } = firstCarousel(plan);
    const modes = Object.fromEntries(carousel.slides.map((s) => [s.itemId, 'fit' as const]));
    return makeOverrides({ carousels: { [chapter.id]: { modes } } });
  }

  // prd 3.22.3: modes overrides are ignored for original
  it('ignores modes when the format is original', () => {
    const { applied } = apply('original', modesOverride);

    for (const slide of firstCarousel(applied).carousel.slides) {
      expect(slide).toMatchObject({ mode: 'crop', crop: FULL_FRAME });
    }
  });

  // prd 3.22.3, prd 3.11.2: fixed formats keep the per-slide toggle
  it('applies modes when the format is fixed', () => {
    const { applied } = apply('1:1', modesOverride);

    for (const slide of firstCarousel(applied).carousel.slides) {
      expect(slide).toMatchObject({ mode: 'fit', crop: FULL_FRAME });
    }
  });

  // prd 3.22.3, prd 3.19.2: added and replaced slides are framed for the plan format
  it('frames added and replaced slides for the plan format', () => {
    const addedOf = (plan: TripPlan) => {
      const { chapter, carousel } = firstCarousel(plan);
      const other = plan.chapters[1]?.itemIds[0] ?? '';
      const [from = '', to = ''] = [carousel.slides[0]?.itemId, chapter.alternates[0]];
      return { chapter, other, from, to };
    };

    const { applied } = apply('1:1', (plan) => {
      const { chapter, other, from, to } = addedOf(plan);
      return makeOverrides({
        carousels: { [chapter.id]: { added: [other], replaced: { [from]: to } } },
      });
    });

    const slides = firstCarousel(applied).carousel.slides;
    expect(slides.length).toBe(4);
    for (const slide of slides) {
      expect(slide.mode).toBe('crop');
      expect(slide.crop.w).toBeCloseTo(0.75);
    }
  });

  // prd 3.22.3: overrides are kept across a format change
  it('keeps the slide edits when the plan is rebuilt for another format', () => {
    const items = tripItems();
    const base = build(items, '4:5');
    const { chapter, carousel } = firstCarousel(base);
    const removed = carousel.slides[1]?.itemId ?? '';
    const overrides = makeOverrides({ carousels: { [chapter.id]: { removed: [removed] } } });

    const ids = (format: SlideFormat) =>
      firstCarousel(
        applyOverrides(build(items, format), overrides, items).plan,
      ).carousel.slides.map((s) => s.itemId);

    expect(ids('original')).toEqual(ids('4:5'));
    expect(ids('original')).not.toContain(removed);
  });
});
