import { AppError, isAppError } from '@trip-pack/core';
import { describe, expect, it } from 'vitest';

import type { ExportEntry } from '../src/entries';
import {
  type CarouselJob,
  type RenderCarouselsOptions,
  countSlides,
  listCarousels,
  renderCarousels,
} from '../src/exportCarousels';
import { listOriginals } from '../src/exportOriginals';
import type { ExportSources } from '../src/sources';
import {
  allClosed,
  fakePhoto,
  fakeVideo,
  makePlan,
  mockDecoder,
  mockRenderer,
  rejection,
  textOf,
} from './helpers';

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
  jobs: ReadonlyArray<CarouselJob> = listCarousels(PLAN),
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

describe('listCarousels', () => {
  // prd 2.4: summary → 00_Итоги поездки; chapters → NN_<title>
  it('puts the summary first and numbers chapters by plan position when carousels exist', () => {
    const jobs = listCarousels(PLAN);

    expect(jobs.map((j) => [j.key, j.folder])).toEqual([
      ['summary', '00_Итоги поездки'],
      ['c1', '01_Рим'],
      ['c3', '03_Неаполь'],
    ]);
  });

  // prd 3.12.3: progress total = number of slide files
  it('counts every slide of every listed carousel', () => {
    expect(countSlides(listCarousels(PLAN))).toBe(TOTAL_SLIDES);
  });

  // prd 3.11.2: a carousel excluded from export is skipped
  it('skips carousels when their key is in the skip set', () => {
    const jobs = listCarousels(PLAN, new Set(['summary', 'c3']));

    expect(jobs.map((j) => j.key)).toEqual(['c1']);
  });
});

describe('renderCarousels', () => {
  // prd 2.4 / 3.12.1: NN.jpg in slide order, 01 = cover
  it('yields one JPEG per slide in carousel order when rendering succeeds', async () => {
    const entries = await run({ renderer: mockRenderer() });

    expect(entries.map((e) => e.path.join('/'))).toEqual([
      'carousels/00_Итоги поездки/01.jpg',
      'carousels/00_Итоги поездки/02.jpg',
      'carousels/01_Рим/01.jpg',
      'carousels/01_Рим/02.jpg',
      'carousels/01_Рим/03.jpg',
      'carousels/03_Неаполь/01.jpg',
      'carousels/03_Неаполь/02.jpg',
      'carousels/03_Неаполь/03.jpg',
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

    await run({ renderer, look: 'warm' }, listCarousels(PLAN, new Set(['summary', 'c3'])));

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

    await run({ renderer, sources }, listCarousels(PLAN, new Set(['c1', 'c3'])));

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

    await run({ renderer }, listCarousels(plan));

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

    await run({ renderer, sources }, listCarousels(plan));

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

    expect(listCarousels(plan).map((j) => j.format)).toEqual(['1:1', '1:1', '1:1']);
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
      listCarousels(PLAN, new Set(['c1', 'c3'])).map((j) => ({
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
      details: { reason: 'decode_failed', itemId: 'n1', path: 'carousels/00_Итоги поездки/02.jpg' },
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

describe('listOriginals', () => {
  // prd 2.4 / 3.12.2: originals/NN_<title>/<fileName>, kept photos + videos, collisions " (2)"
  it('lists kept photos and videos by chapter with collision suffixes when videos are on', () => {
    const entries = listOriginals(PLAN, SOURCES);

    expect(entries.map((e) => e.path.join('/'))).toEqual([
      'originals/01_Рим/IMG_1.jpg',
      'originals/01_Рим/IMG_2.jpg',
      'originals/01_Рим/img_1 (2).JPG',
      'originals/01_Рим/IMG_1 (3).jpg',
      'originals/02_Дорога/b.jpg',
      'originals/03_Неаполь/n1.heic',
      'originals/03_Неаполь/n2.jpg',
      'originals/03_Неаполь/n3.jpg',
    ]);
    expect(entries[0]?.data).toBe(SOURCES.get('a1')?.file); // the original File, not a copy
  });

  // prd 2.4: videos toggle
  it('leaves videos out when includeVideos is false', () => {
    const entries = listOriginals(PLAN, SOURCES, { includeVideos: false });

    expect(entries.some((e) => e.data === SOURCES.get('v1')?.file)).toBe(false);
    expect(entries).toHaveLength(7);
  });

  // prd 3.12.2: excluded items are not copied
  it('never lists excluded items', () => {
    const entries = listOriginals(PLAN, SOURCES);

    expect(entries.some((e) => e.data === SOURCES.get('x1')?.file)).toBe(false);
  });

  // prd §4 E_INTERNAL: inconsistent input
  it('throws E_INTERNAL when a kept item has no source', () => {
    let error: unknown;
    try {
      listOriginals(PLAN, new Map());
    } catch (e) {
      error = e;
    }

    expect(isAppError(error) && error.code).toBe('E_INTERNAL');
  });
});
