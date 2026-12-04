/**
 * Synthetic inputs for the headless baseline: camera-like JPEGs (with EXIF + IFD1 thumbnail),
 * PNG/WebP, and short H.264/HEVC MP4s with rotation metadata. Generated in workers.
 */
import {
  BufferTarget,
  CanvasSource,
  canEncodeVideo,
  Mp4OutputFormat,
  Output,
  QUALITY_MEDIUM,
} from 'mediabunny';
import { buildExifApp1, withExif } from './exifWriter';

export type SynthPhotoSpec = {
  index: number;
  kind: 'jpeg' | 'png' | 'webp';
  /** Stored (raw) pixel size; orientation 6 means the viewer shows it rotated. */
  widthPx: number;
  heightPx: number;
  orientation: number;
  /** Thumbnail size [w, h] in raw orientation, or null for no thumbnail. */
  thumb: readonly [number, number] | null;
};

/** Fills a canvas with gradients, shapes and noise so JPEG sizes resemble real photos. */
function paint(canvas: OffscreenCanvas, seed: number): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2d context unavailable');
  const { width: w, height: h } = canvas;
  const g = ctx.createLinearGradient(0, 0, w, h);
  g.addColorStop(0, `hsl(${(seed * 47) % 360} 60% 55%)`);
  g.addColorStop(1, `hsl(${(seed * 47 + 140) % 360} 50% 35%)`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  let s = seed * 2654435761;
  const rnd = (): number => {
    s = (s * 1103515245 + 12345) >>> 0;
    return s / 4294967296;
  };
  for (let i = 0; i < 40; i++) {
    ctx.fillStyle = `hsl(${rnd() * 360} 70% ${30 + rnd() * 40}% / 0.6)`;
    ctx.beginPath();
    ctx.arc(rnd() * w, rnd() * h, (0.02 + rnd() * 0.15) * w, 0, Math.PI * 2);
    ctx.fill();
  }
  // Noise tile (camera-like high-frequency content) repeated over the image.
  const tile = new ImageData(256, 256);
  const d = new Uint32Array(tile.data.buffer);
  for (let i = 0; i < d.length; i++) {
    const v = Math.floor(rnd() * 48);
    d[i] = (60 << 24) | (v << 16) | (v << 8) | v;
  }
  const tc = new OffscreenCanvas(256, 256);
  tc.getContext('2d')?.putImageData(tile, 0, 0);
  const pattern = ctx.createPattern(tc, 'repeat');
  if (pattern) {
    ctx.fillStyle = pattern;
    ctx.fillRect(0, 0, w, h);
  }
}

const MIME = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' } as const;
const EXT = { jpeg: 'jpg', png: 'png', webp: 'webp' } as const;

export async function synthPhoto(spec: SynthPhotoSpec): Promise<File> {
  const canvas = new OffscreenCanvas(spec.widthPx, spec.heightPx);
  paint(canvas, spec.index + 1);
  let blob = await canvas.convertToBlob({ type: MIME[spec.kind], quality: 0.92 });
  if (spec.kind === 'jpeg') {
    let thumb: Uint8Array | null = null;
    if (spec.thumb) {
      const tc = new OffscreenCanvas(spec.thumb[0], spec.thumb[1]);
      tc.getContext('2d')?.drawImage(canvas, 0, 0, spec.thumb[0], spec.thumb[1]);
      thumb = new Uint8Array(
        await (await tc.convertToBlob({ type: 'image/jpeg', quality: 0.7 })).arrayBuffer(),
      );
    }
    const app1 = buildExifApp1({
      orientation: spec.orientation,
      widthPx: spec.widthPx,
      heightPx: spec.heightPx,
      thumbnail: thumb,
    });
    blob = await withExif(blob, app1);
  }
  const name = `synthetic-${String(spec.index).padStart(4, '0')}.${EXT[spec.kind]}`;
  return new File([blob], name, { type: MIME[spec.kind], lastModified: Date.UTC(2026, 6, 14) });
}

/** Encodes a short synthetic MP4 (rotation 90 like a portrait phone clip). Null if the codec can't be encoded. */
export async function synthVideo(codec: 'avc' | 'hevc', seconds: number): Promise<File | null> {
  const width = 1920;
  const height = 1080;
  if (!(await canEncodeVideo(codec, { width, height }))) return null;
  const canvas = new OffscreenCanvas(width, height);
  const output = new Output({ format: new Mp4OutputFormat(), target: new BufferTarget() });
  const source = new CanvasSource(canvas, { codec, bitrate: QUALITY_MEDIUM });
  output.addVideoTrack(source, { rotation: 90, frameRate: 30 });
  output.setMetadataTags({
    creationTime: new Date(Date.UTC(2026, 6, 14, 16, 30)),
    // Synthetic location (ISO 6709), not a real user location.
    raw: { 'com.apple.quicktime.location.ISO6709': '+10.0000+020.0000/' },
  });
  await output.start();
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2d context unavailable');
  const frames = Math.round(seconds * 30);
  for (let i = 0; i < frames; i++) {
    ctx.fillStyle = `hsl(${(i * 4) % 360} 60% 50%)`;
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = '#fff';
    ctx.fillRect((i * 20) % width, height / 3, 200, 200);
    await source.add(i / 30, 1 / 30);
  }
  await output.finalize();
  const buffer = output.target.buffer;
  if (!buffer) return null;
  return new File([buffer], `synthetic-${codec}.mp4`, {
    type: 'video/mp4',
    lastModified: Date.UTC(2026, 6, 14),
  });
}
