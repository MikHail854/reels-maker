/** Builds the synthetic file set in workers (no user files needed). */
import { WorkerPool } from './pool';
import type { SynthPhotoSpec } from './synthetic';

export function syntheticSpecs(count: number): SynthPhotoSpec[] {
  return Array.from({ length: count }, (_, index): SynthPhotoSpec => {
    const slot = index % 10;
    if (slot === 8 || slot === 9) {
      return {
        index,
        kind: slot === 8 ? 'png' : 'webp',
        widthPx: 2048,
        heightPx: 1536,
        orientation: 1,
        thumb: null,
      };
    }
    // 12 MP camera JPEG; half portrait via EXIF Orientation 6; thumbnails: none / 160×120 / 320×240.
    const t = index % 5;
    const thumb = t === 0 ? null : t === 1 ? ([320, 240] as const) : ([160, 120] as const);
    return {
      index,
      kind: 'jpeg',
      widthPx: 4032,
      heightPx: 3024,
      orientation: index % 2 ? 6 : 1,
      thumb,
    };
  });
}

export async function makeSyntheticSet(
  count: number,
  workers: number,
  log: (m: string) => void,
): Promise<File[]> {
  const pool = new WorkerPool(workers);
  try {
    log(`generating ${count} synthetic photos…`);
    const photos = await pool.map(
      syntheticSpecs(count),
      (api, spec) => api.synthPhoto(spec),
      (d, n) => {
        if (d % 25 === 0 || d === n) log(`  generated ${d}/${n}`);
      },
    );
    const api = pool.apis[0];
    const videos: File[] = [];
    for (const codec of ['avc', 'hevc'] as const) {
      const v = api
        ? await api.synthVideo(codec, 3).catch((e: unknown) => {
            log(`  synthetic ${codec} video failed: ${String(e)}`);
            return null;
          })
        : null;
      log(
        `  synthetic ${codec} video: ${v ? `${(v.size / 1048576).toFixed(1)} MB` : 'encoder unsupported'}`,
      );
      if (v) videos.push(v);
    }
    return [...photos, ...videos];
  } finally {
    pool.terminate();
  }
}
