function luminance(pixels: Uint8ClampedArray, i: number) {
  return ((pixels[i] ?? 0) * 3 + (pixels[i + 1] ?? 0) * 6 + (pixels[i + 2] ?? 0)) / 10;
}

export function frameScore(pixels: Uint8ClampedArray, previous?: Uint8ClampedArray): number {
  let clipped = 0;
  let detail = 0;
  let change = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    const light = luminance(pixels, i);
    if (light < 12 || light > 243) clipped++;
    if (i % 256) detail += Math.abs(light - luminance(pixels, i - 4));
    if (i >= 256) detail += Math.abs(light - luminance(pixels, i - 256));
    if (previous) change += Math.abs(light - luminance(previous, i));
  }
  const count = pixels.length / 4;
  const motion = change / count;
  return (
    Math.min(30, detail / count) -
    (40 * clipped) / count +
    Math.min(10, motion) -
    Math.max(0, motion - 45)
  );
}

/** Keep the weakest frame influential so a blackout cannot hide behind a sharp frame. */
export function windowScore(scores: readonly number[]) {
  if (!scores.length) return -Infinity;
  return scores.reduce((sum, value) => sum + value, 0) / scores.length + Math.min(...scores) / 2;
}

function waitFor(video: HTMLVideoElement, event: string, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const listeners = new AbortController();
    const options = { signal: listeners.signal };
    const timer = setTimeout(() => finish(false), 10000);
    function finish(ok: boolean) {
      clearTimeout(timer);
      listeners.abort();
      if (ok) resolve();
      else reject(new Error('Video sampling interrupted'));
    }
    video.addEventListener(event, () => finish(true), options);
    video.addEventListener('error', () => finish(false), options);
    signal.addEventListener('abort', () => finish(false), options);
  });
}

/** Sample up to twelve five-second windows without disturbing the visible player. */
export async function suggestMoment(
  file: File,
  signal: AbortSignal,
  progress: (percent: number) => void,
) {
  const video = document.createElement('video');
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 36;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Canvas unavailable');
  const url = URL.createObjectURL(file);
  try {
    video.muted = true;
    video.preload = 'auto';
    video.src = url;
    await waitFor(video, 'loadedmetadata', signal);
    const duration = video.duration;
    if (!Number.isFinite(duration) || duration <= 0) return null;
    const length = Math.min(duration, 5);
    const windows = Math.min(12, Math.ceil(duration / 5));
    let best = -Infinity;
    let start = 0;
    const last = duration - length;
    const step = last / Math.max(1, windows - 1);
    const offsets = Array.from({ length: windows }, (_, i) => Math.min(last, step * i));
    const total = windows + (step > 0.5 ? 4 : 0);
    for (let i = 0; i < total; i++) {
      if (i === windows) {
        const radius = Math.min(step / 3, 1);
        for (const shift of [-2, -1, 1, 2]) {
          offsets.push(Math.max(0, Math.min(last, start + shift * radius)));
        }
      }
      const offset = offsets[i] ?? 0;
      progress(Math.round((100 * i) / total));
      if (offsets.indexOf(offset) !== i) continue;
      let previous: Uint8ClampedArray | undefined;
      const scores: number[] = [];
      for (const fraction of [0.1, 0.3, 0.5, 0.7, 0.9]) {
        signal.throwIfAborted();
        video.currentTime = offset + fraction * length;
        await waitFor(video, 'seeked', signal);
        ctx.drawImage(video, 0, 0, 64, 36);
        const pixels = ctx.getImageData(0, 0, 64, 36).data;
        scores.push(frameScore(pixels, previous));
        previous = pixels;
      }
      const score = windowScore(scores);
      if (score > best) {
        best = score;
        start = Math.floor(offset * 100) / 100;
      }
    }
    progress(100);
    return best > 0 ? { start, end: Math.min(duration, start + length) } : null;
  } finally {
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  }
}
