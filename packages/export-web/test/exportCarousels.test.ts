import { AppError, isAppError } from '@trip-pack/core';
import { describe, expect, it } from 'vitest';

import type { ExportEntry } from '../src/entries';
import {
  type CarouselJob,
  type RenderCarouselsOptions,
  countSlides,
  estimateSlidesBytes,
  renderCarousels,
} from '../src/exportCarousels';
import type { ExportSources } from '../src/sources';
import {
  allClosed,
  fakePhoto,
  fakeVideo,
  jobsOf,
  makePlan,
  mockDecoder,
  mockRenderer,
  overridesWith,
  rejection,
  textOf,
} from './helpers';

const MIB = 1024 ** 2;

const PLAN = makePlan(
  [
    {
      id: 'c1',
      title: 'Рим',
      photos: ['a1', 'a2', 'a3'],
      videos: ['v1'],
      slides: ['a2', 'a1', 'a3'],
    },
    { id: 'c2', title: 'Дорога', photos: ['b1'] },
    { id: 'c3', title: 'Неаполь', photos: ['n1', 'n2', 'n3'], slides: ['n1', 'n2', 'n3'] },
  ],
  { summarySlides: ['a2', 'n1'], excluded: ['x1'] },
);

const SOURCES: ExportSources = new Map([
  ['a1', fakePhoto('IMG_1.jpg')],
  ['a2', fakePhoto('IMG_2.jpg')],
  ['a3', fakePhoto('img_1.JPG')],
  ['v1', fakeVideo('IMG_1.jpg')],
  ['b1', fakePhoto('b.jpg')],
  ['n1', fakePhoto('n1.heic')],
  ['n2', fakePhoto('n2.jpg')],
  ['n3', fakePhoto('n3.jpg')],
  ['x1', fakePhoto('excluded.jpg')],
]);

async function collect(entries: AsyncIterable<ExportEntry>): Promise<ExportEntry[]> {
  const out: ExportEntry[] = [];
  for await (const entry of entries) out.push(entry);
  return out;
}

const TOTAL_SLIDES = 8; // summary 2 + Рим 3 + Неаполь 3

function run(
  options: Partial<RenderCarouselsOptions> & Pick<RenderCarouselsOptions, 'renderer'>,
  jobs: ReadonlyArray<CarouselJob> = jobsOf(PLAN),
): Promise<ExportEntry[]> {
  return collect(
    renderCarousels(jobs, {
      decodeSource: mockDecoder().decode,
      sources: SOURCES,
      look: 'natural',
      signal: new AbortController().signal,
      ...options,
    }),
  );
}

/** Jobs of PLAN without the carousels with the given keys (excluded from saving). */
function jobsWithout(...keys: string[]): CarouselJob[] {
  return jobsOf(
    PLAN,
    overridesWith(Object.fromEntries(keys.map((k) => [k, { excludedFromExport: true }]))),
  );
}

describe('listCarousels', () => {
  // prd 3.22.7.3: <NN title>, NN = publication number (summary 00), title = full chapter title
  it('names folders by publication number and full title when carousels exist', () => {
    const jobs = jobsOf(PLAN);

    expect(jobs.map((j) => [j.key, j.number, j.title, j.folder])).toEqual([
      ['summary', '00', 'Итоги поездки', '00 Итоги поездки'],
      ['c1', '01', 'Рим', '01 Рим'],
      ['c3', '02', 'Неаполь', '02 Неаполь'],
    ]);
  });

  // prd 3.12.3: progress total = number of slide files
  it('counts every slide of every listed carousel', () => {
    expect(countSlides(jobsOf(PLAN))).toBe(TOTAL_SLIDES);
  });

  // prd 3.22.7.3: excluded-from-save carousels are skipped; the numbers close the gap
  it('skips carousels excluded from saving and renumbers the rest', () => {
    const jobs = jobsWithout('summary', 'c1');

    expect(jobs.map((j) => j.folder)).toEqual(['01 Неаполь']);
  });

  // prd 3.22.7.3 / 3.22.6.7: a title override names the folder
  it('uses the title override when the carousel was renamed', () => {
    const jobs = jobsOf(
      PLAN,
      overridesWith({ c1: { title: 'Вечный город' }, summary: { title: 'Италия' } }),
    );

    expect(jobs.map((j) => j.folder)).toEqual(['00 Италия', '01 Вечный город', '02 Неаполь']);
  });

  // prd 3.22.7.3: name sanitising as before
  it('sanitizes the title part of the folder name when it has forbidden characters', () => {
    const jobs = jobsOf(PLAN, overridesWith({ c1: { title: 'Рим: день/ночь?' } }));

    expect(jobs[1]?.folder).toBe('01 Рим_ день_ночь_');
  });

  // prd 3.22.6.6: numbers follow the publication order within a day group
  it('numbers carousels in the effective publication order when carouselOrder reorders a day', () => {
    const plan = makePlan([
      { id: 'c1', title: 'Утро', photos: ['a1'], slides: ['a1'] },
      { id: 'c2', title: 'Вечер', photos: ['b1'], slides: ['b1'] },
    ]);
    const sameDay = {
      ...plan,
      chapters: plan.chapters.map((c) => ({ ...c, dateFrom: plan.chapters[0]?.dateFrom ?? 0 })),
    };

    const jobs = jobsOf(sameDay, overridesWith({}, ['c2', 'c1']));

    expect(jobs.map((j) => j.folder)).toEqual(['01 Вечер', '02 Утро']);
  });

  // prd 3.22.6.6: 100+ carousels widen every number, the summary included
  it('pads numbers to three digits when there are 100 or more carousels', () => {
    const chapters = Array.from({ length: 100 }, (_, i) => ({
      id: `c${String(i)}`,
      title: `Глава ${String(i)}`,
      photos: [`p${String(i)}`],
      slides: [`p${String(i)}`],
    }));
    const plan = makePlan(chapters, { summarySlides: ['p0'] });

    const folders = jobsOf(plan).map((j) => j.folder);

    expect([folders[0], folders[1], folders[100]]).toEqual([
      '000 Итоги поездки',
      '001 Глава 0',
      '100 Глава 99',
    ]);
  });
});

describe('estimateSlidesBytes', () => {
  // prd 3.22.7.2: estimate s × 1.5 MiB
  it('estimates 1.5 MiB per slide', () => {
    expect(estimateSlidesBytes(10)).toBe(15 * MIB);
  });
});

describe('renderCarousels', () => {
  // prd 3.22.7.3: <NN title>/NN.jpg in slide order, 01 = cover; no carousels/ level
  it('yields one JPEG per slide in carousel order when rendering succeeds', async () => {
    const entries = await run({ renderer: mockRenderer() });

    expect(entries.map((e) => e.path.join('/'))).toEqual([
      '00 Итоги поездки/01.jpg',
      '00 Итоги поездки/02.jpg',
      '01 Рим/01.jpg',
      '01 Рим/02.jpg',
      '01 Рим/03.jpg',
      '02 Неаполь/01.jpg',
      '02 Неаполь/02.jpg',
      '02 Неаполь/03.jpg',
    ]);
  });

  // prd 2.4: the cover of Рим is slide a2
  it('puts the rendered bytes of each slide into its entry', async () => {
    const entries = await run({ renderer: mockRenderer() });

    expect(await textOf(entries[2]?.data as Blob)).toBe('jpeg:a2');
  });

  // prd 3.17.1: 3000-wide crop (w 1) → w_src 3000 → clamped to 2160×2700, with the trip look
  it('renders every slide at the size of its source with the trip look', async () => {
    const renderer = mockRenderer();

    await run({ renderer, look: 'warm' }, jobsWithout('summary', 'c3'));

    expect(renderer.calls.map((c) => [c.size, c.look])).toEqual(
      Array(3).fill([{ widthPx: 2160, heightPx: 2700 }, 'warm']),
    );
  });

  // prd 3.17.1: the output size is per slide — a small source is upscaled to 1080×1350, a mid one
  // keeps its width (fit 1500 → 1500×1875)
  it('picks the output size per slide when the sources differ in resolution', async () => {
    const renderer = mockRenderer();
    const sources: ExportSources = new Map([
      ['a2', fakePhoto('a2.jpg', 800, 1000)],
      ['n1', fakePhoto('n1.jpg', 1500, 1000)],
    ]);

    await run({ renderer, sources }, jobsWithout('c1', 'c3'));

    expect(renderer.calls.map((c) => c.size)).toEqual([
      { widthPx: 1080, heightPx: 1350 },
      { widthPx: 1500, heightPx: 1875 },
    ]);
  });

  // prd 3.22.3: the output size follows the plan's slide format (3000×4000 sources, w_src 3000
  // → W 2160; H by the format aspect, `original` by the photo's own 3:4 aspect)
  it.each([
    ['4:5', { widthPx: 2160, heightPx: 2700 }],
    ['3:4', { widthPx: 2160, heightPx: 2880 }],
    ['1:1', { widthPx: 2160, heightPx: 2160 }],
    ['original', { widthPx: 2160, heightPx: 2880 }],
  ] as const)('renders %s slides at the size of that format', async (format, size) => {
    const renderer = mockRenderer();
    const plan = makePlan([{ id: 'c1', title: 'Рим', photos: ['a1'], slides: ['a1'] }], {
      format,
    });

    await run({ renderer }, jobsOf(plan));

    expect(renderer.calls.map((c) => c.size)).toEqual([size]);
  });

  // prd 3.22.3: an `original` slide keeps each photo's own aspect (landscape and portrait mixed)
  it('sizes original slides by each source aspect when the photos differ', async () => {
    const renderer = mockRenderer();
    const plan = makePlan(
      [{ id: 'c1', title: 'Рим', photos: ['a1', 'a2'], slides: ['a1', 'a2'] }],
      {
        format: 'original',
      },
    );
    const sources: ExportSources = new Map([
      ['a1', fakePhoto('a1.jpg', 4032, 3024)],
      ['a2', fakePhoto('a2.jpg', 1000, 4000)],
    ]);

    await run({ renderer, sources }, jobsOf(plan));

    expect(renderer.calls.map((c) => c.size)).toEqual([
      { widthPx: 2160, heightPx: 1620 },
      { widthPx: 1024, heightPx: 4096 }, // 1:4 → long side capped at 4096
    ]);
  });

  // prd 3.22.3: every job carries the plan's format
  it('copies the plan format into every carousel job', () => {
    const plan = makePlan(
      [
        { id: 'c1', title: 'Рим', photos: ['a1'], slides: ['a1'] },
        { id: 'c2', title: 'Неаполь', photos: ['n1'], slides: ['n1'] },
      ],
      { summarySlides: ['a1', 'n1'], format: '1:1' },
    );

    expect(jobsOf(plan).map((j) => j.format)).toEqual(['1:1', '1:1', '1:1']);
  });

  // prd 3.17.1: decode size follows the output size (crop 1 × 0.9375 of 3000×4000 → output
  // 2160×2700 → required 2160 × 2880 → scale 0.72)
  it('decodes each source at the size its output needs', async () => {
    const decoder = mockDecoder();

    await run({ renderer: mockRenderer(), decodeSource: decoder.decode });

    expect(decoder.requests[2]).toEqual({ itemId: 'a2', widthPx: 2160, heightPx: 2880 });
  });

  // prd 3.17.1: a source below the minimum is upscaled by the renderer, never by the decoder
  it('decodes a small source at its full size when the output is upscaled', async () => {
    const decoder = mockDecoder();
    const sources: ExportSources = new Map([['a2', fakePhoto('a2.jpg', 800, 1000)]]);

    await run(
      { renderer: mockRenderer(), decodeSource: decoder.decode, sources },
      jobsWithout('c1', 'c3').map((j) => ({
        ...j,
        slides: j.slides.slice(0, 1),
      })),
    );

    expect(decoder.requests).toEqual([{ itemId: 'a2', widthPx: 800, heightPx: 1000 }]);
  });

  // reels-conventions §4 / planning §3: bounded in-flight work
  it('reaches exactly 2 renders in flight with the default concurrency', async () => {
    const renderer = mockRenderer({ barrier: { count: 2, total: TOTAL_SLIDES } });

    await run({ renderer });

    expect(renderer.maxInFlight()).toBe(2);
  });

  it('keeps 1 render in flight when the concurrency is 1', async () => {
    // Decodes resolve in microtasks and each render waits for a macrotask: with a bound above 1
    // the next render would start before the current one settles.
    const pool = await Promise.all(
      Array.from({ length: TOTAL_SLIDES }, () => createImageBitmap(new ImageData(4, 4))),
    );
    const decodeSource = () => Promise.resolve(pool.shift() as ImageBitmap);
    const renderer = mockRenderer();

    await run({ renderer, decodeSource, concurrency: 1 });

    expect(renderer.maxInFlight()).toBe(1);
  });

  // prd 3.13: every ImageBitmap closed
  it('closes every decoded bitmap when the export succeeds', async () => {
    const decoder = mockDecoder();

    await run({ renderer: mockRenderer(), decodeSource: decoder.decode });

    expect(decoder.bitmaps).toHaveLength(TOTAL_SLIDES);
    expect(allClosed(decoder.bitmaps)).toBe(true);
  });

  // prd 3.12.4 / §4: a lost WebGL context is an export failure
  it('maps a lost WebGL context to E_EXPORT_FAILED and releases all work', async () => {
    const lost = new AppError('E_INTERNAL', 'lost', { details: { reason: 'webgl_context_lost' } });
    const renderer = mockRenderer({ fail: () => lost });
    const decoder = mockDecoder();

    const error = await rejection(run({ renderer, decodeSource: decoder.decode }));

    expect(error).toMatchObject({
      code: 'E_EXPORT_FAILED',
      details: { reason: 'webgl_context_lost', itemId: 'a2' },
    });
    expect(allClosed(decoder.bitmaps)).toBe(true);
    expect(renderer.inFlight()).toBe(0);
  });

  // prd 3.12.4: a slide that cannot be decoded fails the export
  it('maps a slide decode failure to E_EXPORT_FAILED and releases all work', async () => {
    const renderer = mockRenderer();
    const decoder = mockDecoder({
      fail: (itemId) =>
        itemId === 'n1'
          ? new AppError('E_DECODE_FAILED', 'bad', { details: { itemId } })
          : undefined,
    });

    const error = await rejection(run({ renderer, decodeSource: decoder.decode }));

    expect(error).toMatchObject({
      code: 'E_EXPORT_FAILED',
      details: { reason: 'decode_failed', itemId: 'n1', path: '00 Итоги поездки/02.jpg' },
    });
    expect(allClosed(decoder.bitmaps)).toBe(true);
    expect(renderer.inFlight()).toBe(0);
  });

  // prd 3.13: the bitmap of a slide still rendering when its neighbour fails is closed
  it('closes the bitmap of slide 1 when slide 2 fails to decode while slide 1 renders', async () => {
    const decoder = mockDecoder({
      fail: (itemId) => (itemId === 'n1' ? new AppError('E_DECODE_FAILED', 'bad') : undefined),
    });
    const renderer = mockRenderer({
      hold: (request) => (request.slide.itemId === 'a2' ? decoder.failed : Promise.resolve()),
    });

    const error = await rejection(run({ renderer, decodeSource: decoder.decode }));

    expect(isAppError(error) && error.code).toBe('E_EXPORT_FAILED');
    expect(renderer.calls[0]?.slide.itemId).toBe('a2');
    expect(allClosed(decoder.bitmaps.slice(0, 1))).toBe(true); // slide 1 (a2)
    expect(allClosed(decoder.bitmaps)).toBe(true);
    expect(renderer.inFlight()).toBe(0);
  });

  // prd §4 E_INTERNAL: inconsistent input
  it('rejects with E_INTERNAL when a slide has no source', async () => {
    const error = await rejection(run({ renderer: mockRenderer(), sources: new Map() }));

    expect(isAppError(error) && error.code).toBe('E_INTERNAL');
  });

  // prd 3.12.3 / 3.13
  it('rejects with E_CANCELLED and closes bitmaps when aborted mid-way', async () => {
    const controller = new AbortController();
    const decoder = mockDecoder();
    const renderer = mockRenderer({
      fail: (request) => {
        if (request.slide.itemId === 'a1') controller.abort();
        return undefined;
      },
    });

    const error = await rejection(
      run({ renderer, decodeSource: decoder.decode, signal: controller.signal }),
    );

    expect(isAppError(error) && error.code).toBe('E_CANCELLED');
    expect(allClosed(decoder.bitmaps)).toBe(true);
    expect(renderer.calls.length).toBeLessThan(TOTAL_SLIDES);
  });
});
