import { describe, expect, it } from 'vitest';
import { performanceText } from './performanceReport';

it('reports only aggregate measurements, even if new private fields appear', () => {
  const time = {
    totalMs: 1234,
    prepareMs: 17,
    analysisMs: 1200,
    planMs: 17,
    waitForPlanMs: 0,
    nearDuplicatesMs: 4,
    pixelCacheHits: 3,
    tasks: { heic: { calls: 2, totalMs: 37, maxMs: 22 }, extra: { path: 'PRIVATE.jpg' } },
    runtime: {
      clipThreads: 6,
      heicPaths: { native: 0, webcodecs: 1, libheif: 0 },
      clip: { jobs: 2, modelMs: 84, busyMs: 91, waitMs: 3, peakWorkers: 1 },
      coordinates: 'PRIVATE',
    },
    items: ['PRIVATE.jpg'],
  };
  const text = performanceText(time, { fromCache: 4, tier1: 10, tier2: 8 }, 12, 2, 0, 0);
  expect(text).not.toContain('PRIVATE');
  expect(text).toContain('1.234');
  expect(text).toContain('42.00');
  expect(text).toContain('WebCodecs 1');
  expect(text).toContain('0.004');
  expect(text).toContain('HEIC / HEIF · 2');
});

const base = {
  totalMs: 1000,
  prepareMs: 0,
  analysisMs: 1000,
  planMs: 0,
  waitForPlanMs: 0,
  pixelCacheHits: 0,
  tasks: {},
  runtime: { clipThreads: 0, heicPaths: { native: 0, webcodecs: 0, libheif: 0 } },
};
const stats = { fromCache: 0, tier1: 0, tier2: 0 };

describe('performanceText decode backend', () => {
  // prd 3.25.1.5
  it.each([
    ['worker', 'Декодирование · отдельный поток'],
    ['thread', 'Декодирование · главный поток'],
  ] as const)('names the decode backend when it is %s', (decodeBackend, line) => {
    const time = { ...base, runtime: { ...base.runtime, decodeBackend } };

    const text = performanceText(time, stats, 1, 0, 0, 0);

    expect(text).toContain(line);
  });

  // prd 3.25.1.5
  it('omits the decode line when nothing was decoded', () => {
    const time = { ...base, runtime: { ...base.runtime, decodeBackend: 'none' as const } };

    const text = performanceText(time, stats, 1, 0, 0, 0);

    expect(text).not.toContain('Декодирование');
  });
});

describe('performanceText main thread', () => {
  // prd 3.25.3
  it('shows the long-task count, total in seconds and maximum in ms when measured', () => {
    const time = {
      ...base,
      mainThread: { supported: true, count: 7, totalMs: 1234.5, maxMs: 310.4 },
    };

    const text = performanceText(time, stats, 1, 0, 0, 0);

    expect(text).toContain('Главный поток · длинных задач 7 · сумма 1.234 с · максимум 310 мс');
  });

  // prd 3.25.3
  it('says the main thread is not measured when longtask is unsupported', () => {
    const time = { ...base, mainThread: { supported: false, count: 0, totalMs: 0, maxMs: 0 } };

    const text = performanceText(time, stats, 1, 0, 0, 0);

    expect(text).toContain('Главный поток · не измеряется');
  });

  // prd 3.25.3
  it('words the decoder probe as the interval between files', () => {
    const time = {
      ...base,
      runtime: {
        ...base.runtime,
        hevcQueue: { waits: 1, totalMs: 10, maxMs: 10, maxHeldMs: 20 },
        concurrency: {
          initial: 2,
          current: 1,
          trials: 5,
          normalMs: 605.94,
          limitedMs: 314,
          singleFiles: 0,
          singleMs: 0,
          parallelFiles: 0,
          parallelMs: 0,
        },
      },
    };

    const text = performanceText(time, stats, 1, 0, 0, 0);

    expect(text).toContain('Интервал между файлами при пробе, мс · при 2 — 605.9 · при 1 — 314.0');
    expect(text).not.toContain('Последняя проба');
  });
});
