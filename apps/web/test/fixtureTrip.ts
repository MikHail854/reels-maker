/**
 * A synthetic ≈ 40-file trip generated in the browser at test time (no committed binaries, no
 * real user media): canvas JPEGs with a minimal EXIF (date, offset, make, GPS), PNG screenshots,
 * a burst, an exact duplicate, a dark and a blurred photo, an undated photo, an unreadable file
 * and two H.264 MP4 clips muxed by mediabunny. Coordinates are made-up city centres.
 */
import type { PickedFile } from '@trip-pack/media-web';
import { BufferTarget, CanvasSource, Mp4OutputFormat, Output, QUALITY_LOW } from 'mediabunny';

/** Two trip days in two cities ≥ 30 km apart (two chapters, prd 3.6.2). */
const DAYS = [
  { date: '2026:07:14', gps: { lat: 41.0082, lon: 28.9784 } },
  { date: '2026:07:15', gps: { lat: 38.4237, lon: 27.1428 } },
] as const;
export const PHOTOS_PER_DAY = 14;
const TZ = '+03:00';
/** Mtime of every generated file (EXIF dates come first, prd 3.1.6). */
const MTIME_MS = Date.UTC(2026, 6, 20, 12);

// --- minimal EXIF (TIFF little-endian): IFD0 Make, Exif IFD dates, GPS IFD ---

type Entry = { tag: number; type: 2 | 4 | 5; count: number; data: Uint8Array };

function ascii(tag: number, text: string): Entry {
  const data = new TextEncoder().encode(`${text}\0`);
  return { tag, type: 2, count: data.length, data };
}

function long(tag: number, value: number): Entry {
  const data = new Uint8Array(4);
  new DataView(data.buffer).setUint32(0, value, true);
  return { tag, type: 4, count: 1, data };
}

function degrees(tag: number, value: number): Entry {
  const abs = Math.abs(value);
  const data = new Uint8Array(24);
  const dv = new DataView(data.buffer);
  const parts = [
    Math.floor(abs),
    Math.floor((abs % 1) * 60),
    Math.round(((abs * 60) % 1) * 60_000),
  ];
  parts.forEach((n, i) => {
    dv.setUint32(i * 8, n, true);
    dv.setUint32(i * 8 + 4, i === 2 ? 1000 : 1, true);
  });
  return { tag, type: 5, count: 3, data };
}

function ifdBytes(entries: Entry[]): number {
  const extra = entries.reduce(
    (s, e) => s + (e.data.length > 4 ? e.data.length + (e.data.length % 2) : 0),
    0,
  );
  return 2 + entries.length * 12 + 4 + extra;
}

function writeIfd(tiff: Uint8Array, offset: number, entries: Entry[]): void {
  const dv = new DataView(tiff.buffer);
  const sorted = [...entries].sort((a, b) => a.tag - b.tag);
  dv.setUint16(offset, sorted.length, true);
  let dataOffset = offset + 2 + sorted.length * 12 + 4;
  sorted.forEach((e, i) => {
    const p = offset + 2 + i * 12;
    dv.setUint16(p, e.tag, true);
    dv.setUint16(p + 2, e.type, true);
    dv.setUint32(p + 4, e.count, true);
    if (e.data.length <= 4) tiff.set(e.data, p + 8);
    else {
      dv.setUint32(p + 8, dataOffset, true);
      tiff.set(e.data, dataOffset);
      dataOffset += e.data.length + (e.data.length % 2);
    }
  });
}

type Exif = { make?: string; date: string; gps?: { lat: number; lon: number } };

function exifApp1(exif: Exif): Uint8Array<ArrayBuffer> {
  const ifd0 = exif.make === undefined ? [] : [ascii(0x010f, exif.make), ascii(0x0110, 'T1')];
  const dates = [ascii(0x9003, exif.date), ascii(0x9011, TZ)];
  const gps = exif.gps
    ? [
        ascii(0x0001, 'N'),
        degrees(0x0002, exif.gps.lat),
        ascii(0x0003, 'E'),
        degrees(0x0004, exif.gps.lon),
      ]
    : [];
  const pointers = [long(0x8769, 0), ...(gps.length > 0 ? [long(0x8825, 0)] : [])];
  const exifOffset = 8 + ifdBytes([...ifd0, ...pointers]);
  const gpsOffset = exifOffset + ifdBytes(dates);
  const tiff = new Uint8Array(gpsOffset + (gps.length > 0 ? ifdBytes(gps) : 0));
  tiff.set([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00]);
  const realPointers = [
    long(0x8769, exifOffset),
    ...(gps.length > 0 ? [long(0x8825, gpsOffset)] : []),
  ];
  writeIfd(tiff, 8, [...ifd0, ...realPointers]);
  writeIfd(tiff, exifOffset, dates);
  if (gps.length > 0) writeIfd(tiff, gpsOffset, gps);
  const header = new TextEncoder().encode('Exif\0\0');
  const length = 2 + header.length + tiff.length;
  const app1 = new Uint8Array(2 + length);
  app1.set([0xff, 0xe1, length >> 8, length & 0xff]);
  app1.set(header, 4);
  app1.set(tiff, 4 + header.length);
  return app1;
}

// --- pixels ---

/** Deterministic PRNG (tests only). */
function prng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

type Look = 'scene' | 'dark' | 'blurred';

/** A 320×240 "photo": random colored shapes per seed (distinct dHash), or dark / blurred. */
function paint(seed: number, look: Look): OffscreenCanvas {
  const canvas = new OffscreenCanvas(320, 240);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2d context unavailable');
  if (look === 'dark') {
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, 320, 240);
    return canvas;
  }
  const rnd = prng(seed);
  const color = (): string =>
    `rgb(${String(Math.floor(rnd() * 255))},${String(Math.floor(rnd() * 255))},${String(Math.floor(rnd() * 255))})`;
  if (look === 'blurred') ctx.filter = 'blur(12px)';
  ctx.fillStyle = color();
  ctx.fillRect(0, 0, 320, 240);
  for (let i = 0; i < 40; i++) {
    ctx.fillStyle = color();
    ctx.fillRect(rnd() * 300, rnd() * 220, 10 + rnd() * 120, 10 + rnd() * 90);
  }
  return canvas;
}

async function jpeg(seed: number, exif: Exif | null, look: Look = 'scene'): Promise<Blob> {
  const blob = await paint(seed, look).convertToBlob({ type: 'image/jpeg', quality: 0.9 });
  if (exif === null) return blob;
  return new Blob([blob.slice(0, 2), exifApp1(exif), blob.slice(2)], { type: 'image/jpeg' });
}

async function mp4(seed: number, creationTime: Date): Promise<Blob> {
  const output = new Output({
    format: new Mp4OutputFormat({ fastStart: 'in-memory' }),
    target: new BufferTarget(),
  });
  const canvas = paint(seed, 'scene');
  const source = new CanvasSource(canvas, { codec: 'avc', bitrate: QUALITY_LOW });
  output.addVideoTrack(source, { frameRate: 10 });
  output.setMetadataTags({ creationTime });
  await output.start();
  for (let i = 0; i < 10; i++) await source.add(i / 10, 1 / 10);
  await output.finalize();
  const buffer = output.target.buffer;
  if (!buffer) throw new Error('mux produced no buffer');
  return new Blob([buffer], { type: 'video/mp4' });
}

function file(blob: Blob, path: string): PickedFile {
  const name = path.slice(path.lastIndexOf('/') + 1);
  return {
    file: new File([blob], name, { type: blob.type, lastModified: MTIME_MS }),
    relativePath: path,
  };
}

const pad = (n: number): string => String(n).padStart(2, '0');

/** What the fixture contains, for assertions. */
export type FixtureTrip = {
  readonly picked: ReadonlyArray<PickedFile>;
  readonly burst: ReadonlyArray<string>;
  readonly exactCopy: string;
  readonly screenshots: ReadonlyArray<string>;
  readonly dark: string;
  readonly blurred: string;
  readonly undated: string;
  readonly unreadable: string;
  readonly videos: ReadonlyArray<string>;
};

/** Builds the fixture trip (≈ 40 files). */
export async function buildFixtureTrip(): Promise<FixtureTrip> {
  const picked: PickedFile[] = [];
  let seed = 1;
  for (const [d, day] of DAYS.entries()) {
    for (let i = 0; i < PHOTOS_PER_DAY; i++) {
      const date = `${day.date} ${pad(10 + Math.floor(i / 6))}:${pad((i % 6) * 9)}:00`;
      picked.push(
        file(
          await jpeg(seed++, { make: 'TestCam', date, gps: day.gps }),
          `trip/d${String(d + 1)}_${pad(i)}.jpg`,
        ),
      );
    }
  }
  const day1 = DAYS[0];
  // Burst (prd 3.4): the same shot 2 s apart → one near-duplicate group of 3.
  const burst = await Promise.all(
    [0, 2, 4].map(async (s) =>
      file(
        await jpeg(999, { make: 'TestCam', date: `${day1.date} 16:00:${pad(s)}`, gps: day1.gps }),
        `trip/burst_${pad(s)}.jpg`,
      ),
    ),
  );
  const first = picked[0] as PickedFile;
  const exactCopy = file(first.file, 'trip/copy/d1_00.jpg'); // same bytes → exact duplicate (prd 3.1.4)
  const screenshots = await Promise.all(
    [1, 2].map(async (n) =>
      file(
        await paint(500 + n, 'scene').convertToBlob({ type: 'image/png' }),
        `trip/Screenshot_${String(n)}.png`,
      ),
    ),
  );
  const dark = file(
    await jpeg(700, { make: 'TestCam', date: `${day1.date} 17:00:00`, gps: day1.gps }, 'dark'),
    'trip/dark.jpg',
  );
  const blurred = file(
    await jpeg(701, { make: 'TestCam', date: `${day1.date} 17:10:00`, gps: day1.gps }, 'blurred'),
    'trip/blurred.jpg',
  );
  const undated = file(await jpeg(702, null), 'trip/no_exif.jpg');
  const unreadable = file(
    new Blob([new Uint8Array(64).fill(7)], { type: 'image/jpeg' }),
    'trip/broken.jpg',
  );
  const videos = [
    file(await mp4(800, new Date(Date.UTC(2026, 6, 14, 9, 30))), 'trip/clip1.mp4'),
    file(await mp4(801, new Date(Date.UTC(2026, 6, 15, 9, 30))), 'trip/clip2.mp4'),
  ];
  picked.push(...burst, exactCopy, ...screenshots, dark, blurred, undated, unreadable, ...videos);
  const id = (p: PickedFile): string =>
    `${p.relativePath}:${String(p.file.size)}:${String(p.file.lastModified)}`;
  return {
    picked,
    burst: burst.map(id),
    exactCopy: id(exactCopy),
    screenshots: screenshots.map(id),
    dark: id(dark),
    blurred: id(blurred),
    undated: id(undated),
    unreadable: id(unreadable),
    videos: videos.map(id),
  };
}
