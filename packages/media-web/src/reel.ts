import { cropWindow, type Faces } from '@trip-pack/core';

export type ReelShot =
  | { photo: () => Promise<ImageBitmap>; faces?: Faces | null; frames?: number }
  | { file: File; start: number; end: number };

const fps = 30;
const width = 1080;
const height = 1920;

/** Decode size at which a photo of this size fills the frame without upscaling (aspect capped at 3:1). */
export function reelPhotoSize(source: { readonly width: number; readonly height: number }) {
  const ratio = source.width / source.height;
  const aspect = ratio > 0 && Number.isFinite(ratio) ? Math.min(3, Math.max(1 / 3, ratio)) : 1;
  return {
    widthPx: Math.max(width, Math.ceil(height * aspect)),
    heightPx: Math.max(height, Math.ceil(width / aspect)),
  };
}

export function reelFrames(shot: ReelShot) {
  if ('photo' in shot) return shot.frames ?? 60;
  if (!(shot.start >= 0 && shot.end > shot.start && shot.end - shot.start <= 60)) {
    throw new RangeError('Invalid video interval');
  }
  return Math.max(1, Math.round((shot.end - shot.start) * fps));
}

/** A silent vertical edit. Only one source and the output buffer stay live. */
export async function renderReel(
  shots: readonly ReelShot[],
  signal: AbortSignal,
  progress: (percent: number) => void,
): Promise<Blob> {
  const total = shots.reduce((n, shot) => n + reelFrames(shot), 0);
  if (!total || total > 30 * fps) throw new RangeError('Invalid reel length');
  const {
    ALL_FORMATS,
    Input,
    BlobSource,
    CanvasSink,
    CanvasSource,
    Output,
    BufferTarget,
    Mp4OutputFormat,
  } = await import('mediabunny');
  signal.throwIfAborted();
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('Canvas unavailable');
  const target = new BufferTarget();
  const output = new Output({ target, format: new Mp4OutputFormat() });
  const composite = new OffscreenCanvas(width, height);
  const mix = composite.getContext('2d', { alpha: false });
  const previous = new OffscreenCanvas(width, height);
  const snapshot = previous.getContext('2d', { alpha: false });
  if (!mix || !snapshot) throw new Error('Canvas unavailable');
  const source = new CanvasSource(composite, { codec: 'avc', bitrate: 6000000 });
  output.addVideoTrack(source, { frameRate: fps });
  let frame = 0;
  let cut = 0,
    transition = 0,
    length = 0;
  const push = async () => {
    signal.throwIfAborted();
    mix.drawImage(canvas, 0, 0);
    if (transition && frame - cut < length) {
      const t = (frame - cut + 1) / length;
      const ease = t * t * (3 - 2 * t);
      mix.save();
      mix.globalAlpha = 1 - ease;
      const zoom = transition === 2 ? ease * 0.13 : 0;
      const x = transition === 3 ? -width * ease : (-width * zoom) / 2;
      mix.drawImage(previous, x, (-height * zoom) / 2, width * (1 + zoom), height * (1 + zoom));
      mix.restore();
    }
    await source.add(frame / fps, 1 / fps);
    frame++;
    if (frame % 10 === 0) progress(Math.floor((99 * frame) / total));
  };
  try {
    await output.start();
    for (const [index, shot] of shots.entries()) {
      signal.throwIfAborted();
      const count = reelFrames(shot);
      cut = frame;
      length = Math.min(9, Math.floor(count / 3));
      transition = index % 4;
      if (transition) snapshot.drawImage(composite, 0, 0);
      if ('photo' in shot) {
        const image = await shot.photo();
        try {
          // Full screen like the videos: the 9:16 window follows the faces, then zooms in slowly.
          const crop = cropWindow(
            { width: image.width, height: image.height, faces: shot.faces ?? null },
            width / height,
          );
          for (let i = 0; i < count; i++) {
            const zoom = 1 + (0.045 * i) / Math.max(1, count - 1);
            const w = (crop.w * image.width) / zoom,
              h = (crop.h * image.height) / zoom;
            const x = (crop.x + crop.w / 2) * image.width - w / 2,
              y = (crop.y + crop.h / 2) * image.height - h / 2;
            ctx.drawImage(image, x, y, w, h, 0, 0, width, height);
            await push();
          }
        } finally {
          image.close();
        }
      } else {
        const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(shot.file) });
        try {
          const track = await input.getPrimaryVideoTrack();
          if (!track) throw new Error('Missing video');
          const sink = new CanvasSink(track, { width, height, fit: 'contain', poolSize: 2 });
          const times = Array.from({ length: count }, (_, i) => shot.start + i / fps);
          const first = frame;
          for await (const sample of sink.canvasesAtTimestamps(times)) {
            if (!sample) throw new Error('Missing frame');
            ctx.drawImage(sample.canvas, 0, 0);
            await push();
          }
          if (frame - first !== count) throw new Error('Incomplete clip');
        } finally {
          input.dispose();
        }
      }
    }
    signal.throwIfAborted();
    source.close();
    await output.finalize();
    signal.throwIfAborted();
    if (!target.buffer) throw new Error('Missing output');
    return new Blob([target.buffer], { type: 'video/mp4' });
  } catch (error) {
    await output.cancel().catch(() => undefined);
    throw error;
  }
}
