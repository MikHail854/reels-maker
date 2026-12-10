import { AppError, LUT_IDS, type TripPlan, isAppError } from '@trip-pack/core';
import { type LutUrls, createRendererWorkerClient } from '@trip-pack/render-web';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { exportOneCarousel } from '../src/exportCarousel';
import {
  type DirectoryExportOptions,
  type ZipExportOptions,
  exportTripToDirectory,
  startZipExport,
} from '../src/exportTrip';
import { type ExportSource, createBrowserDecodeSource } from '../src/sources';
import {
  bytesOf,
  containsAscii,
  jobsOf,
  jpegHeaderMarkers,
  makeJpeg,
  makePlan,
  opfsTestDir,
  readZip,
  rejection,
  removeOpfsTestDir,
  withExif,
} from './helpers';

/** Never fetched: the `natural` look uses no LUT. Same-origin paths keep the loader happy. */
const LUT_URLS = Object.fromEntries(LUT_IDS.map((id) => [id, `/luts/${id}.cube`])) as LutUrls;

/** Synthetic "camera" metadata that must not reach the exported JPEGs (prd 2.4). */
const LEAK_MARKER = 'LEAKCAM-GPS-55.75N';

async function sources(): Promise<Map<string, ExportSource>> {
  const jpeg = withExif(await makeJpeg(600, 800), LEAK_MARKER, 1);
  return new Map(
    ['a', 'b', 'c'].map((id): [string, ExportSource] => [
      id,
      {
        file: new File([jpeg], `${id}.jpg`, { type: 'image/jpeg' }),
        kind: 'photo',
        widthPx: 600,
        heightPx: 800,
      },
    ]),
  );
}

/** Sources plus the explicit browser-native decoder (export requires one, Task 19 wires HEIC). */
async function withDecoder(): Promise<{
  sources: Map<string, ExportSource>;
  decodeSource: ReturnType<typeof createBrowserDecodeSource>;
}> {
  const map = await sources();
  return { sources: map, decodeSource: createBrowserDecodeSource(map) };
}

const PLAN = makePlan([
  { id: 'c1', title: 'Рим', photos: ['a', 'b', 'c'], slides: ['a', 'b', 'c'] },
]);

function expectCleanJpeg(bytes: Uint8Array): void {
  const markers = jpegHeaderMarkers(bytes);
  // Chromium's encoder embeds the sRGB ICC profile (APP2 `ICC_PROFILE`): a colour space tag, not
  // capture metadata (prd 2.4: sRGB). Everything else — APP1 (EXIF/XMP), APP3…APP15, COM — is absent.
  const metadata = markers.filter((m) => (m >= 0xe1 && m <= 0xef && m !== 0xe2) || m === 0xfe);
  expect(metadata).toEqual([]);
  if (markers.includes(0xe2)) expect(containsAscii(bytes, 'ICC_PROFILE')).toBe(true);
  expect(containsAscii(bytes, 'Exif')).toBe(false);
  expect(containsAscii(bytes, LEAK_MARKER)).toBe(false);
}

/** `T` with `plan` instead of `carousels` + `look` (distributes over the renderer-source union). */
type WithPlan<T> = T extends unknown
  ? Omit<T, 'carousels' | 'look'> & { readonly plan: TripPlan }
  : never;

/** Saves every carousel of `plan` into one ZIP part (prd 3.22.7.3). */
async function zipAll({ plan, ...rest }: WithPlan<ZipExportOptions>) {
  return (await startZipExport({ ...rest, carousels: jobsOf(plan), look: plan.look })).part;
}

/** Saves every carousel of `plan` into a directory (prd 3.22.7.3). */
function dirAll({ plan, ...rest }: WithPlan<DirectoryExportOptions>) {
  return exportTripToDirectory({ ...rest, carousels: jobsOf(plan), look: plan.look });
}

let dirs: FileSystemDirectoryHandle[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(dirs.map((d) => removeOpfsTestDir(d)));
  dirs = [];
});

describe('export with the real renderer worker', () => {
  // prd 3.17.1 / 2.4: a 600-wide source is upscaled to the 1080×1350 minimum; metadata stripped
  it('exports 1080×1350 JPEGs without metadata into a ZIP when the source has EXIF', async () => {
    const started = performance.now();

    const result = await zipAll({
      plan: PLAN,
      ...(await withDecoder()),
      tripName: 'Trip',
      lutUrls: LUT_URLS,
    });

    const entries = readZip(await bytesOf(result.blob));
    console.info(`export-web: 3 slides → ZIP in ${Math.round(performance.now() - started)} ms`);
    expect(entries.map((e) => e.name)).toEqual([
      'Trip/01 Рим/01.jpg',
      'Trip/01 Рим/02.jpg',
      'Trip/01 Рим/03.jpg',
    ]);
    for (const entry of entries) {
      expectCleanJpeg(entry.data);
      const bitmap = await createImageBitmap(new Blob([entry.data], { type: 'image/jpeg' }));
      expect([bitmap.width, bitmap.height]).toEqual([1080, 1350]);
      bitmap.close();
    }
  });

  // prd 3.22.3: exported JPEG dimensions follow the plan's slide format (600×800 source → W 1080)
  it.each([
    ['1:1', [1080, 1080]],
    ['3:4', [1080, 1440]],
    ['original', [1080, 1440]],
  ] as const)('exports %s slides as %o JPEGs', async (format, dims) => {
    const plan = makePlan([{ id: 'c1', title: 'Рим', photos: ['a'], slides: ['a'] }], { format });

    const result = await zipAll({
      plan,
      ...(await withDecoder()),
      tripName: 'Trip',
      lutUrls: LUT_URLS,
    });

    const [entry] = readZip(await bytesOf(result.blob));
    const bitmap = await createImageBitmap(new Blob([entry?.data ?? new Uint8Array()]));
    expect([bitmap.width, bitmap.height]).toEqual(dims);
    bitmap.close();
  });

  it('writes the same JPEGs into a directory when exporting to a folder', async () => {
    const dir = await opfsTestDir('real');
    dirs.push(dir);

    const result = await dirAll({
      plan: PLAN,
      ...(await withDecoder()),
      tripName: 'Trip',
      directory: dir,
      lutUrls: LUT_URLS,
    });

    const folder = await (
      await dir.getDirectoryHandle(result.folderName)
    ).getDirectoryHandle('01 Рим');
    const file = await (await folder.getFileHandle('01.jpg')).getFile();
    expectCleanJpeg(await bytesOf(file));
    expect(result.fileCount).toBe(3);
  });

  // prd 3.12.3 / 3.13: cancel → E_CANCELLED and the owned worker is terminated
  it('rejects with E_CANCELLED and terminates its worker once when cancelled', async () => {
    const terminate = vi.spyOn(Worker.prototype, 'terminate');
    const controller = new AbortController();

    const error = await rejection(
      zipAll({
        plan: PLAN,
        ...(await withDecoder()),
        tripName: 'Trip',
        lutUrls: LUT_URLS,
        signal: controller.signal,
        onProgress: (p) => {
          if (p.done === 1) controller.abort();
        },
      }),
    );

    expect(isAppError(error) && error.code).toBe('E_CANCELLED');
    expect(terminate).toHaveBeenCalledTimes(1);
  });

  // prd 3.13: the worker the export created is released after a successful export
  it('terminates its own worker exactly once after a successful export', async () => {
    const terminate = vi.spyOn(Worker.prototype, 'terminate');

    await zipAll({
      plan: PLAN,
      ...(await withDecoder()),
      tripName: 'Trip',
      lutUrls: LUT_URLS,
    });

    expect(terminate).toHaveBeenCalledTimes(1);
  });

  // prd 3.22.7.5 / 3.13: each part renders its own carousels with a worker released per part
  it('terminates the worker of each part once that part of a split ZIP is built', async () => {
    const terminate = vi.spyOn(Worker.prototype, 'terminate');
    const { sources, decodeSource } = await withDecoder();
    const plan = makePlan([
      { id: 'c1', title: 'Рим', photos: ['a', 'b'], slides: ['a', 'b'] },
      { id: 'c2', title: 'Неаполь', photos: ['c'], slides: ['c'] },
    ]);

    const step = await startZipExport({
      carousels: jobsOf(plan),
      look: plan.look,
      sources,
      decodeSource,
      tripName: 'Trip',
      lutUrls: LUT_URLS,
      maxPartBytes: 1,
    });
    const terminatedAfterPart1 = terminate.mock.calls.length;
    const second = await step.next?.();

    expect(terminatedAfterPart1).toBe(1);
    expect(terminate).toHaveBeenCalledTimes(2);
    expect(step.part).toMatchObject({ partCount: 2, fileCount: 2 });
    expect(readZip(await bytesOf(second?.part.blob ?? new Blob())).map((e) => e.name)).toEqual([
      'Trip/02 Неаполь/01.jpg',
    ]);
  });

  // prd 3.22.7.1: one carousel as JPEG Files for Web Share, no metadata
  it('renders one carousel into clean JPEG Files named 01.jpg… for sharing', async () => {
    const terminate = vi.spyOn(Worker.prototype, 'terminate');
    const job = jobsOf(PLAN)[0];
    if (job === undefined) throw new Error('fixture plan has no carousel');

    const files = await exportOneCarousel({
      job,
      look: PLAN.look,
      ...(await withDecoder()),
      lutUrls: LUT_URLS,
    });

    expect(files.map((f) => [f.name, f.type])).toEqual([
      ['01.jpg', 'image/jpeg'],
      ['02.jpg', 'image/jpeg'],
      ['03.jpg', 'image/jpeg'],
    ]);
    for (const file of files) expectCleanJpeg(await bytesOf(file));
    expect(terminate).toHaveBeenCalledTimes(1);
  });

  // prd 3.12.4 / 3.13: a producer failure releases the bitmaps and the owned worker
  it('fails with decode_failed and terminates its worker when a slide cannot be decoded', async () => {
    const terminate = vi.spyOn(Worker.prototype, 'terminate');
    const { sources, decodeSource } = await withDecoder();
    const decoded: ImageBitmap[] = [];
    const failing: typeof decodeSource = async (itemId, target, signal) => {
      if (itemId === 'b') throw new AppError('E_DECODE_FAILED', 'bad', { details: { itemId } });
      const bitmap = await decodeSource(itemId, target, signal);
      decoded.push(bitmap);
      return bitmap;
    };

    const error = await rejection(
      zipAll({
        plan: PLAN,
        sources,
        decodeSource: failing,
        tripName: 'Trip',
        lutUrls: LUT_URLS,
      }),
    );

    expect(error).toMatchObject({
      code: 'E_EXPORT_FAILED',
      details: { reason: 'decode_failed', itemId: 'b' },
    });
    expect(decoded.every((b) => b.width === 0)).toBe(true);
    expect(terminate).toHaveBeenCalledTimes(1);
  });

  // prd 3.13: a caller-owned renderer stays alive (e.g. the preview client)
  it('does not dispose a caller-owned renderer client', async () => {
    const client = createRendererWorkerClient({ lutUrls: LUT_URLS });
    const terminate = vi.spyOn(Worker.prototype, 'terminate');
    const { sources, decodeSource } = await withDecoder();

    try {
      await zipAll({
        plan: PLAN,
        sources,
        decodeSource,
        tripName: 'Trip',
        renderer: client,
      });
      const target = { widthPx: 600, heightPx: 800 };
      const bitmap = await decodeSource('a', target, new AbortController().signal);
      const slide = PLAN.chapters[0]?.carousel?.slides[0];
      if (slide === undefined) throw new Error('fixture plan has no slide');
      const again = await client.renderToJpeg({
        slide,
        bitmap,
        look: 'natural',
        size: { widthPx: 108, heightPx: 135 },
      });

      expect(terminate).not.toHaveBeenCalled();
      expect(again.size).toBeGreaterThan(0);
    } finally {
      client.dispose();
    }
  });
});
