import { AppError, LUT_IDS, isAppError } from '@trip-pack/core';
import { type LutUrls, createRendererWorkerClient } from '@trip-pack/render-web';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { exportTripToDirectory, exportTripToZip, startZipExport } from '../src/exportTrip';
import { type ExportSource, createBrowserDecodeSource } from '../src/sources';
import {
  bytesOf,
  containsAscii,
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

    const result = await exportTripToZip({
      plan: PLAN,
      ...(await withDecoder()),
      tripName: 'Trip',
      lutUrls: LUT_URLS,
    });

    const entries = readZip(await bytesOf(result.blob));
    console.info(`export-web: 3 slides → ZIP in ${Math.round(performance.now() - started)} ms`);
    expect(entries.map((e) => e.name)).toEqual([
      'Trip/carousels/01_Рим/01.jpg',
      'Trip/carousels/01_Рим/02.jpg',
      'Trip/carousels/01_Рим/03.jpg',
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

    const result = await exportTripToZip({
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

    const result = await exportTripToDirectory({
      plan: PLAN,
      ...(await withDecoder()),
      tripName: 'Trip',
      directory: dir,
      lutUrls: LUT_URLS,
    });

    const folder = await (
      await dir.getDirectoryHandle(result.folderName)
    )
      .getDirectoryHandle('carousels')
      .then((c) => c.getDirectoryHandle('01_Рим'));
    const file = await (await folder.getFileHandle('01.jpg')).getFile();
    expectCleanJpeg(await bytesOf(file));
    expect(result.fileCount).toBe(3);
  });

  // prd 3.12.3 / 3.13: cancel → E_CANCELLED and the owned worker is terminated
  it('rejects with E_CANCELLED and terminates its worker once when cancelled', async () => {
    const terminate = vi.spyOn(Worker.prototype, 'terminate');
    const controller = new AbortController();

    const error = await rejection(
      exportTripToZip({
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

    await exportTripToZip({
      plan: PLAN,
      ...(await withDecoder()),
      tripName: 'Trip',
      lutUrls: LUT_URLS,
    });

    expect(terminate).toHaveBeenCalledTimes(1);
  });

  // prd 3.17.2: only part 1 renders, so its worker is released before later parts are built
  it('terminates its own worker once part 1 of a split ZIP is built', async () => {
    const terminate = vi.spyOn(Worker.prototype, 'terminate');
    const { sources, decodeSource } = await withDecoder();

    const step = await startZipExport({
      plan: PLAN,
      sources,
      decodeSource,
      tripName: 'Trip',
      lutUrls: LUT_URLS,
      originals: { includeVideos: true },
      maxPartBytes: 1,
    });
    const terminatedAfterPart1 = terminate.mock.calls.length;
    const second = await step.next?.();

    expect(terminatedAfterPart1).toBe(1);
    expect(terminate).toHaveBeenCalledTimes(1);
    expect(step.part.partCount).toBe(4);
    expect(second?.part.fileName).toBe('Trip — часть 2.zip');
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
      exportTripToZip({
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
      await exportTripToZip({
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
