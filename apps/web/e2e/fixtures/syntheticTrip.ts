/**
 * Synthetic trip for the E2E specs (no committed binaries, no user media): the pixels are drawn
 * by the browser (OffscreenCanvas → JPEG), a minimal EXIF APP1 (date, offset, make, GPS) is
 * spliced in here, and the files are written to a temp folder with a fixed mtime — so a second
 * pick of the same paths yields the same item ids (`relativePath:size:lastModified`, prd 2.2) and
 * hits the analysis cache (prd 3.9.1). Coordinates are made-up city centres ≥ 30 km apart, two
 * days → two chapters (prd 3.6.2).
 */
import { mkdtempSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Page } from '@playwright/test';

const DAYS = [
  { date: '2026:07:14', gps: { lat: 41.0082, lon: 28.9784 } },
  { date: '2026:07:15', gps: { lat: 38.4237, lon: 27.1428 } },
] as const;
const PHOTOS_PER_DAY = 9;
/**
 * Optional second place on day 1 (afternoon, ≥ 30 km from the morning city → a chapter boundary,
 * prd 3.6.2): day 1 then has two carousels, so a day group can be reordered (prd 3.22.6.6).
 */
const DAY1_SECOND_PLACE = { gps: { lat: 40.1828, lon: 29.0665 }, fromHour: 14 } as const;
/**
 * Paint seed of the first photo. With the quality floor (prd 3.16.5) only photos at or above the
 * trip's P50 cover score are slides and near-identical ones are skipped (prd 3.16.2): with these
 * seeds each day keeps ≥ 3 distinct strong photos (both chapters get a carousel) — chosen
 * empirically with the shipped models (4 slides per day; seeds 13–18 all give every carousel).
 * Re-pick when the selection rules change: a day without a carousel also removes «Итоги поездки».
 */
const FIRST_SEED = 16;
const TZ = '+03:00';
/** Fixed mtime (seconds) of every written file: stable item ids across picks. */
const MTIME_SEC = Date.UTC(2026, 6, 20, 12) / 1000;

// --- minimal EXIF (TIFF little-endian): IFD0 Make, Exif IFD dates, GPS IFD ---

type Entry = { tag: number; type: 2 | 4 | 5; count: number; data: Buffer };

function ascii(tag: number, text: string): Entry {
  const data = Buffer.from(`${text}\0`, 'latin1');
  return { tag, type: 2, count: data.length, data };
}

function long(tag: number, value: number): Entry {
  const data = Buffer.alloc(4);
  data.writeUInt32LE(value);
  return { tag, type: 4, count: 1, data };
}

function degrees(tag: number, value: number): Entry {
  const abs = Math.abs(value);
  const data = Buffer.alloc(24);
  const parts = [
    Math.floor(abs),
    Math.floor((abs % 1) * 60),
    Math.round(((abs * 60) % 1) * 60_000),
  ];
  parts.forEach((n, i) => {
    data.writeUInt32LE(n, i * 8);
    data.writeUInt32LE(i === 2 ? 1000 : 1, i * 8 + 4);
  });
  return { tag, type: 5, count: 3, data };
}

function ifdBytes(entries: ReadonlyArray<Entry>): number {
  const extra = entries.reduce(
    (s, e) => s + (e.data.length > 4 ? e.data.length + (e.data.length % 2) : 0),
    0,
  );
  return 2 + entries.length * 12 + 4 + extra;
}

function writeIfd(tiff: Buffer, offset: number, entries: ReadonlyArray<Entry>): void {
  const sorted = [...entries].sort((a, b) => a.tag - b.tag);
  tiff.writeUInt16LE(sorted.length, offset);
  let dataOffset = offset + 2 + sorted.length * 12 + 4;
  sorted.forEach((e, i) => {
    const p = offset + 2 + i * 12;
    tiff.writeUInt16LE(e.tag, p);
    tiff.writeUInt16LE(e.type, p + 2);
    tiff.writeUInt32LE(e.count, p + 4);
    if (e.data.length <= 4) e.data.copy(tiff, p + 8);
    else {
      tiff.writeUInt32LE(dataOffset, p + 8);
      e.data.copy(tiff, dataOffset);
      dataOffset += e.data.length + (e.data.length % 2);
    }
  });
}

type Exif = { readonly date: string; readonly gps: { lat: number; lon: number } };

function exifApp1(exif: Exif): Buffer {
  const ifd0 = [ascii(0x010f, 'E2ECam')];
  const dates = [ascii(0x9003, exif.date), ascii(0x9011, TZ)];
  const gps = [
    ascii(0x0001, 'N'),
    degrees(0x0002, exif.gps.lat),
    ascii(0x0003, 'E'),
    degrees(0x0004, exif.gps.lon),
  ];
  const exifOffset = 8 + ifdBytes([...ifd0, long(0x8769, 0), long(0x8825, 0)]);
  const gpsOffset = exifOffset + ifdBytes(dates);
  const tiff = Buffer.alloc(gpsOffset + ifdBytes(gps));
  Buffer.from([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00]).copy(tiff);
  writeIfd(tiff, 8, [...ifd0, long(0x8769, exifOffset), long(0x8825, gpsOffset)]);
  writeIfd(tiff, exifOffset, dates);
  writeIfd(tiff, gpsOffset, gps);
  const header = Buffer.from('Exif\0\0', 'latin1');
  const length = 2 + header.length + tiff.length;
  return Buffer.concat([Buffer.from([0xff, 0xe1, length >> 8, length & 0xff]), header, tiff]);
}

/** Inserts the APP1 segment right after SOI. */
function withExif(jpeg: Buffer, exif: Exif): Buffer {
  return Buffer.concat([jpeg.subarray(0, 2), exifApp1(exif), jpeg.subarray(2)]);
}

// --- pixels (drawn in the page) ---

type Paint = { readonly seed: number; readonly dark: boolean };

/** JPEG bytes (base64, no EXIF) of 800×600 random-shape "photos" (distinct per seed). */
async function paintJpegs(page: Page, paints: ReadonlyArray<Paint>): Promise<Buffer[]> {
  const encoded = await page.evaluate(async (list) => {
    const out: string[] = [];
    for (const { seed, dark } of list) {
      let s = seed >>> 0;
      const rnd = (): number => {
        s = (s + 0x6d2b79f5) >>> 0;
        let t = s;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
      };
      const canvas = new OffscreenCanvas(800, 600);
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('2d context unavailable');
      const color = (): string =>
        `hsl(${String(Math.floor(rnd() * 360))}, 70%, ${String(30 + Math.floor(rnd() * 40))}%)`;
      ctx.fillStyle = dark ? '#000' : color();
      ctx.fillRect(0, 0, 800, 600);
      // A different pattern family per seed: abstract images of one family embed so close
      // together that near-identical-slide filtering (prd 3.16.2) would drop them.
      const style = dark ? -1 : seed % 6;
      for (let i = 0; i < 60; i++) {
        ctx.fillStyle = color();
        ctx.strokeStyle = color();
        ctx.lineWidth = 6 + rnd() * 20;
        ctx.beginPath();
        if (style === 0) {
          ctx.arc(rnd() * 800, rnd() * 600, 10 + rnd() * 90, 0, Math.PI * 2);
          ctx.fill();
        } else if (style === 1 && i < 12) {
          ctx.fillRect(0, i * 50, 800, 25 + rnd() * 25);
        } else if (style === 2 && i < 48) {
          ctx.fillRect((i % 8) * 100, Math.floor(i / 8) * 100, 100, 100);
        } else if (style === 3 && i < 20) {
          ctx.arc(400, 300, 20 + i * 20, 0, Math.PI * 2);
          ctx.stroke();
        } else if (style === 4) {
          const x = rnd() * 800;
          const y = rnd() * 600;
          ctx.moveTo(x, y);
          ctx.lineTo(x + 40 + rnd() * 120, y + rnd() * 80);
          ctx.lineTo(x + rnd() * 60, y + 60 + rnd() * 120);
          ctx.fill();
        } else if (style === 5 && i < 30) {
          ctx.moveTo(i * 60 - 600, 0);
          ctx.lineTo(i * 60, 600);
          ctx.stroke();
        }
      }
      const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.9 });
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let binary = '';
      bytes.forEach((b) => (binary += String.fromCharCode(b)));
      out.push(btoa(binary));
    }
    return out;
  }, paints);
  return encoded.map((b64) => Buffer.from(b64, 'base64'));
}

/** What the written trip contains (absolute paths), for assertions. */
export type SyntheticTrip = {
  readonly dir: string;
  /** Every media file to pick. */
  readonly files: ReadonlyArray<string>;
  /** Dated, distinct, well-exposed photos per day. */
  readonly photos: number;
  /** File names expected in the excluded bin. */
  readonly dark: string;
  readonly exactCopy: string;
};

/** Options of {@link writeSyntheticTrip}. */
export type SyntheticTripOptions = {
  /** Adds 9 photos in a second city on day 1 afternoon (three chapters, two on day 1). */
  readonly secondPlaceOnDay1?: boolean;
};

const pad = (n: number): string => String(n).padStart(2, '0');

function write(dir: string, name: string, bytes: Buffer): string {
  const path = join(dir, name);
  writeFileSync(path, bytes);
  utimesSync(path, MTIME_SEC, MTIME_SEC);
  return path;
}

/**
 * Writes the trip (2 days × 9 photos, a dark photo, an exact copy; optionally 9 more photos in a
 * second city on day 1) to a new temp folder. `page` only draws pixels; it must be on an origin
 * with OffscreenCanvas (any page works).
 */
export async function writeSyntheticTrip(
  page: Page,
  options: SyntheticTripOptions = {},
): Promise<SyntheticTrip> {
  const dir = mkdtempSync(join(tmpdir(), 'trip-pack-e2e-'));
  const extra = options.secondPlaceOnDay1 === true ? PHOTOS_PER_DAY : 0;
  const days = DAYS.length * PHOTOS_PER_DAY;
  const total = days + extra;
  const paints: Paint[] = Array.from({ length: total }, (_, i) => ({
    seed: i + FIRST_SEED,
    dark: false,
  }));
  const jpegs = await paintJpegs(page, [...paints, { seed: 999, dark: true }]);
  const files: string[] = [];
  DAYS.forEach((day, d) => {
    for (let i = 0; i < PHOTOS_PER_DAY; i++) {
      const date = `${day.date} ${pad(10 + Math.floor(i / 3))}:${pad((i % 3) * 15)}:00`;
      const jpeg = jpegs[d * PHOTOS_PER_DAY + i] as Buffer;
      files.push(
        write(dir, `d${String(d + 1)}_${pad(i)}.jpg`, withExif(jpeg, { date, gps: day.gps })),
      );
    }
  });
  for (let i = 0; i < extra; i++) {
    const hour = DAY1_SECOND_PLACE.fromHour + Math.floor(i / 3);
    const date = `${DAYS[0].date} ${pad(hour)}:${pad((i % 3) * 15)}:00`;
    const jpeg = jpegs[days + i] as Buffer;
    const exif = { date, gps: DAY1_SECOND_PLACE.gps };
    files.push(write(dir, `d1b_${pad(i)}.jpg`, withExif(jpeg, exif)));
  }
  const day1 = DAYS[0];
  const dark = 'dark.jpg';
  files.push(
    write(
      dir,
      dark,
      withExif(jpegs[total] as Buffer, { date: `${day1.date} 18:00:00`, gps: day1.gps }),
    ),
  );
  const exactCopy = 'd1_00_copy.jpg'; // same bytes as d1_00.jpg → exact duplicate (prd 3.1.4)
  files.push(
    write(
      dir,
      exactCopy,
      withExif(jpegs[0] as Buffer, { date: `${day1.date} 10:00:00`, gps: day1.gps }),
    ),
  );
  return { dir, files, photos: PHOTOS_PER_DAY, dark, exactCopy };
}

/** Writes files that are not photos or videos (prd §4 `E_NO_VALID_MEDIA`). */
export function writeNonMedia(): ReadonlyArray<string> {
  const dir = mkdtempSync(join(tmpdir(), 'trip-pack-e2e-'));
  return [
    write(dir, 'notes.txt', Buffer.from('not a photo')),
    write(dir, 'route.gpx', Buffer.from('<gpx/>')),
  ];
}
