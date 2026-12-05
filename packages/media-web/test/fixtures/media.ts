/**
 * Self-made media fixtures, generated in the browser at test time (no committed binaries, no
 * real user photos): canvas JPEG/PNG/WebP with synthetic EXIF, a synthetic HEIF container with
 * an iPhone-like 52-byte `ftyp`, and H.264 MP4/MOV clips muxed by mediabunny.
 */
import {
  BufferTarget,
  CanvasSource,
  type MetadataTags,
  MovOutputFormat,
  Mp4OutputFormat,
  Output,
  QUALITY_LOW,
  type Rotation,
} from 'mediabunny';

import { buildExifApp1, buildTiff, type ExifSpec } from './exif';
import { box, concat, fullBox, str, u16, u32, u8 } from './isobmff';

/** Fixed base time of fixtures: 2026-07-14 12:00 UTC. */
export const BASE_MS = Date.UTC(2026, 6, 14, 12);

async function canvasBlob(width: number, height: number, type: string): Promise<Blob> {
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2d context unavailable');
  ctx.fillStyle = '#3a7';
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = '#c33';
  ctx.fillRect(0, 0, width / 2, height / 2);
  return canvas.convertToBlob({ type, quality: 0.8 });
}

/** JPEG of `width × height` stored pixels with optional EXIF (APP1 right after SOI). */
export async function makeJpeg(width: number, height: number, exif?: ExifSpec): Promise<Blob> {
  const jpeg = await canvasBlob(width, height, 'image/jpeg');
  if (!exif) return jpeg;
  return new Blob([jpeg.slice(0, 2), buildExifApp1(exif), jpeg.slice(2)], { type: 'image/jpeg' });
}

export function makePng(width: number, height: number): Promise<Blob> {
  return canvasBlob(width, height, 'image/png');
}

export function makeWebp(width: number, height: number): Promise<Blob> {
  return canvasBlob(width, height, 'image/webp');
}

/** Options of the synthetic HEIF container. */
export type HeicSpec = {
  width: number;
  height: number;
  /** `irot` angle (counter-clockwise degrees), omitted when 0. */
  rotationDeg?: 0 | 90 | 180 | 270;
  exif?: ExifSpec;
  /** Put `mdat` before `meta` (allowed by ISO BMFF). */
  mdatFirst?: boolean;
  /** Brands in `ftyp` after major/minor; default = iPhone-like 9 brands → 52-byte `ftyp`. */
  compatibleBrands?: ReadonlyArray<string>;
};

const IPHONE_BRANDS = ['mif1', 'MiHB', 'MiHA', 'heix', 'heic', 'MiHE', 'MiPr', 'tmap', 'miaf'];

/**
 * Synthetic HEIF: `ftyp` + `meta` (hdlr, pitm, iinf hvc1+Exif, iloc, iref cdsc, iprp ispe/irot)
 * + `mdat`. The hvc1 payload is dummy bytes: enough for metadata/size, not decodable.
 */
export function makeHeic(spec: HeicSpec): Blob {
  const ftyp = box(
    'ftyp',
    str('heic'),
    u32(0),
    ...(spec.compatibleBrands ?? IPHONE_BRANDS).map(str),
  );
  const exifPayload = spec.exif
    ? concat(u32(6), str('Exif\0\0'), buildTiff(spec.exif))
    : new Uint8Array(0);
  const imageData = new Uint8Array(16).fill(0xaa);
  const metaFor = (dataStart: number): Uint8Array<ArrayBuffer> => {
    const items: Array<[number, string, number, number]> = [
      [1, 'hvc1', dataStart, imageData.length],
    ];
    if (spec.exif) items.push([2, 'Exif', dataStart + imageData.length, exifPayload.length]);
    const infe = (id: number, type: string): Uint8Array =>
      fullBox('infe', 2, 0, u16(id), u16(0), str(type), u8(0));
    const iloc = fullBox(
      'iloc',
      0,
      0,
      u16(0x4400),
      u16(items.length),
      ...items.map(([id, , off, len]) => concat(u16(id), u16(0), u16(1), u32(off), u32(len))),
    );
    const props = [fullBox('ispe', 0, 0, u32(spec.width), u32(spec.height))];
    if (spec.rotationDeg) props.push(box('irot', u8(spec.rotationDeg / 90)));
    const ipma = fullBox(
      'ipma',
      0,
      0,
      u32(1),
      u16(1),
      u8(props.length),
      ...props.map((_, i) => u8(0x80 | (i + 1))),
    );
    return fullBox(
      'meta',
      0,
      0,
      fullBox('hdlr', 0, 0, u32(0), str('pict'), u32(0), u32(0), u32(0), u8(0)),
      fullBox('pitm', 0, 0, u16(1)),
      fullBox('iinf', 0, 0, u16(items.length), ...items.map(([id, type]) => infe(id, type))),
      iloc,
      ...(spec.exif ? [fullBox('iref', 0, 0, box('cdsc', u16(2), u16(1), u16(1)))] : []),
      box('iprp', box('ipco', ...props), ipma),
    );
  };
  const mdatBody = concat(imageData, exifPayload);
  if (spec.mdatFirst) {
    const mdat = box('mdat', mdatBody);
    return new Blob([ftyp, mdat, metaFor(ftyp.length + 8)], { type: 'image/heic' });
  }
  const metaSize = metaFor(0).length;
  const meta = metaFor(ftyp.length + metaSize + 8);
  return new Blob([ftyp, meta, box('mdat', mdatBody)], { type: 'image/heic' });
}

/** Options of a synthetic video clip. */
export type VideoSpec = {
  container: 'mp4' | 'mov';
  width: number;
  height: number;
  rotation?: Rotation;
  frames?: number;
  metadata?: MetadataTags;
  /** How tags are written: Apple `mdta` keys (iPhone) or QuickTime `udta` boxes (Android ©xyz). */
  metadataFormat?: 'mdta' | 'udta';
  /** `quad`: every frame is red/green/blue/white quadrants (orientation checks). */
  pattern?: 'solid' | 'quad';
};

/** H.264 clip muxed by mediabunny (WebCodecs encode in Chromium). */
export async function makeVideo(spec: VideoSpec): Promise<Blob> {
  const formatOptions = spec.metadataFormat ? { metadataFormat: spec.metadataFormat } : {};
  const output = new Output({
    format:
      spec.container === 'mov'
        ? new MovOutputFormat(formatOptions)
        : new Mp4OutputFormat({ fastStart: 'in-memory', ...formatOptions }),
    target: new BufferTarget(),
  });
  const canvas = new OffscreenCanvas(spec.width, spec.height);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2d context unavailable');
  const source = new CanvasSource(canvas, { codec: 'avc', bitrate: QUALITY_LOW });
  output.addVideoTrack(source, {
    frameRate: 10,
    ...(spec.rotation ? { rotation: spec.rotation } : {}),
  });
  if (spec.metadata) output.setMetadataTags(spec.metadata);
  await output.start();
  const frames = spec.frames ?? 5;
  for (let i = 0; i < frames; i++) {
    if (spec.pattern === 'quad') {
      const w = spec.width / 2;
      const h = spec.height / 2;
      for (const [x, y, c] of [
        [0, 0, '#f00'],
        [w, 0, '#0f0'],
        [0, h, '#00f'],
        [w, h, '#fff'],
      ] as const) {
        ctx.fillStyle = c;
        ctx.fillRect(x, y, w, h);
      }
    } else {
      ctx.fillStyle = `rgb(${String(i * 40)}, 80, 120)`;
      ctx.fillRect(0, 0, spec.width, spec.height);
    }
    await source.add(i / 10, 1 / 10);
  }
  await output.finalize();
  const buffer = output.target.buffer;
  if (!buffer) throw new Error('mux produced no buffer');
  return new Blob([buffer], { type: spec.container === 'mov' ? 'video/quicktime' : 'video/mp4' });
}

/** Wraps a blob into a `File` with a fixed `lastModified`. */
export function fileOf(blob: Blob, name: string, lastModified = BASE_MS): File {
  return new File([blob], name, { type: blob.type, lastModified });
}

/** Overrides `File.size` to simulate a huge file without allocating it. */
export function withFakeSize(file: File, sizeBytes: number): File {
  Object.defineProperty(file, 'size', { value: sizeBytes });
  return file;
}

/** A picked file as produced by `pick.ts`. */
export function picked(file: File, relativePath = file.name): { file: File; relativePath: string } {
  return { file, relativePath };
}
