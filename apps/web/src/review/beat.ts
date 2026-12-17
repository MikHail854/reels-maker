/** Estimate pulse from energy attacks sampled at 100 Hz. */
export function beat(samples: Float32Array, rate: number) {
  const step = Math.round(rate / 100);
  const attacks: number[] = [];
  let previous = 0;
  for (let i = 0; i + step <= samples.length; i += step) {
    let energy = 0;
    for (let j = i; j < i + step; j++) energy += Math.abs(samples[j] ?? 0);
    attacks.push(Math.max(0, energy - previous));
    previous = energy;
  }
  let best = 0,
    period = 50;
  for (let lag = 36; lag <= 75; lag++) {
    let score = 0;
    for (let i = lag; i < attacks.length; i++) {
      score += (attacks[i] ?? 0) * (attacks[i - lag] ?? 0);
    }
    if (score > best) {
      best = score;
      period = lag;
    }
  }
  if (!best || attacks.length < 3000) throw new Error('Missing beat or insufficient duration');
  let start = 0,
    peak = 0;
  for (let i = 0; i <= attacks.length - 3000; i++) {
    let score = 0;
    for (let j = i; j < i + 1500; j += period) score += attacks[j] ?? 0;
    if (score > peak) {
      peak = score;
      start = i;
    }
  }
  return { bpm: 6000 / period, start: start / 100 };
}
export type Track = { file: File; bpm: number; start: number };

export function rankTracks(tracks: Track[], videoCount: number, total: number) {
  const target = 100 + (36 * videoCount) / Math.max(1, total);
  return [...tracks].sort((a, b) => Math.abs(a.bpm - target) - Math.abs(b.bpm - target));
}

/** Largest music file decoded into memory (prd 3.26.1). */
const MAX_TRACK_BYTES = 50 * 1024 * 1024;

export async function readTrack(file: File): Promise<Track> {
  if (file.size > MAX_TRACK_BYTES) throw new RangeError('Track file too large');
  const context = new OfflineAudioContext(1, 1, 12000);
  const decoded = await context.decodeAudioData(await file.arrayBuffer());
  return { file, ...beat(decoded.getChannelData(0), decoded.sampleRate) };
}
