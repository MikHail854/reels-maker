import { t } from '../app/i18n/ru';
import type { TripSession } from './session';

type Times = NonNullable<TripSession['timings']>;
const seconds = (ms: number) => (ms / 1000).toFixed(3) + ' с';

/** prd 3.25.3: main-thread long tasks of the analysis stage. */
function mainThreadLine(load: NonNullable<Times['mainThread']>): string {
  if (!load.supported) return t('perf.mainThreadUnsupported');
  return t('perf.mainThread', {
    n: load.count,
    total: seconds(load.totalMs),
    max: Math.round(load.maxMs),
  });
}

// Allow-list only aggregate counters. Debug reports can contain personal information.
export function performanceText(
  time: Times,
  stats: TripSession['stats'],
  photos: number,
  videos: number,
  errors: number,
  warnings: number,
): string {
  const { runtime, tasks } = time;
  const lines = [
    'Первичная обработка · ' + seconds(time.totalMs),
    ...(time.hiddenMs === undefined
      ? []
      : ['Из них в скрытой вкладке · ' + seconds(time.hiddenMs)]),
    'Фото ' +
      String(photos) +
      ' · видео ' +
      String(videos) +
      ' · ошибок ' +
      String(errors) +
      ' · предупреждений ' +
      String(warnings),
    'Подготовка ' + seconds(time.prepareMs),
    'Анализ ' + seconds(time.analysisMs),
    'Ожидание плана ' + seconds(time.waitForPlanMs),
    'План ' + seconds(time.planMs),
    ...(time.nearDuplicatesMs === undefined
      ? []
      : ['  в том числе поиск похожих фото ' + seconds(time.nearDuplicatesMs)]),
    '',
    'Из кэша целиком ' +
      String(stats.fromCache) +
      ' · повторных векторов CLIP ' +
      String(time.pixelCacheHits),
    'Миниатюр ' + String(stats.tier1) + ' · проверок качества ' + String(stats.tier2),
    runtime.clipThreads
      ? 'CLIP · CPU / WASM · потоков ' + String(runtime.clipThreads)
      : 'CLIP не запускался или недоступен',
  ];
  if (runtime.clip?.jobs)
    lines.push(
      'Вычисления ONNX · ' +
        seconds(runtime.clip.modelMs) +
        ' · ' +
        (runtime.clip.modelMs / runtime.clip.jobs).toFixed(2) +
        ' мс/кадр',
    );
  const mainThread = time.mainThread;
  if (mainThread) lines.push(mainThreadLine(mainThread));
  // prd 3.25.1.5: decode worker or the in-thread fallback ('none' = nothing decoded).
  if (runtime.decodeBackend === 'worker') lines.push(t('perf.decodeWorker'));
  if (runtime.decodeBackend === 'thread') lines.push(t('perf.decodeThread'));
  const paths = runtime.heicPaths;
  if (paths && paths.native + paths.webcodecs + paths.libheif > 0)
    lines.push(
      'HEIC · браузер ' +
        String(paths.native) +
        ' · WebCodecs ' +
        String(paths.webcodecs) +
        ' · libheif ' +
        String(paths.libheif),
      'WebCodecs не подтверждает использование GPU.',
    );
  const queue = runtime.hevcQueue;
  const budget = runtime.concurrency;
  if (budget && queue && queue.maxHeldMs > 0) {
    lines.push(
      `Декодеров HEVC · в начале ${budget.initial} · в конце ${budget.current} · проб ${budget.trials}`,
    );
    if (budget.limitedMs > 0)
      // prd 3.25.3: the probe measures the interval between file completions, not decode time.
      lines.push(
        t('perf.probeInterval', {
          initial: budget.initial,
          normal: budget.normalMs.toFixed(1),
          limited: budget.limitedMs.toFixed(1),
        }),
      );
    if (budget.singleFiles && budget.parallelFiles) {
      lines.push(
        'Темп всей обработки после первого файла по лимиту HEVC',
        `При 2 · ${seconds(budget.parallelMs)} · ${(budget.parallelMs / budget.parallelFiles).toFixed(1)} мс/файл`,
        `При 1 · ${seconds(budget.singleMs)} · ${(budget.singleMs / budget.singleFiles).toFixed(1)} мс/файл`,
      );
    }
  }
  if (queue && queue.maxHeldMs > 0) {
    lines.push(
      `Очередь HEVC · ожиданий ${queue.waits} · сумма ${seconds(queue.totalMs)} · максимум ${seconds(queue.maxMs)}`,
      'Максимум с занятым декодером HEVC · ' + seconds(queue.maxHeldMs),
    );
  }
  const posters = runtime.posterStats;
  if (posters && tasks.poster) {
    lines.push(
      `Видео HEVC · ${posters.hevc} · повторов ${posters.retries} · тайм-аутов ${posters.timeouts}`,
      `Без кадра · кодек не поддерживается ${posters.unsupported} · сбоев ${posters.failed}`,
      'Максимум на декодирование кадра без очереди · ' + seconds(posters.maxDecodeMs),
    );
  }
  lines.push('', 'Этап · вызовов · сумма · максимум');
  for (const [key, label] of [
    ['cacheRead', 'Чтение кэша'],
    ['loadClip', 'Запуск CLIP'],
    ['loadFaces', 'Запуск моделей лиц'],
    ['jpeg', 'JPEG'],
    ['heic', 'HEIC / HEIF'],
    ['png', 'PNG'],
    ['webp', 'WebP'],
    ['poster', 'Кадры видео'],
    ['metrics1', 'Хеши и гистограммы'],
    ['clip', 'CLIP'],
    ['metrics2', 'Качество'],
    ['faces', 'Лица'],
  ] as const) {
    const entry = tasks[key];
    if (entry)
      lines.push([label, entry.calls, seconds(entry.totalMs), seconds(entry.maxMs)].join(' · '));
  }
  lines.push('', 'Обработчик · пик параллельных задач · работа · очередь');
  for (const [key, label] of [
    ['clip', 'CLIP'],
    ['metrics', 'Качество и хеши'],
    ['faces', 'Лица'],
  ] as const) {
    const entry = runtime[key];
    if (entry?.jobs)
      lines.push(
        [label, entry.peakWorkers, seconds(entry.busyMs), seconds(entry.waitMs)].join(' · '),
      );
  }
  lines.push(
    '',
    'Этапы идут параллельно. Суммы включают ожидание и могут превышать общее время. Один файл может декодироваться несколько раз.',
  );
  return lines.join('\n');
}
