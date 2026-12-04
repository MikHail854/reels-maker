/** Deterministic synthetic JPEGs for headless speed runs (no user data, no third-party images). */
import { mulberry32 } from './rng';

/** `n` JPEGs of `w`×`h` px with gradients and random shapes (seeded). */
export async function syntheticJpegs(n: number, w = 1024, h = 768, seed = 42): Promise<Blob[]> {
  const rnd = mulberry32(seed);
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2d context unavailable');
  const color = (): string =>
    `hsl(${String(Math.floor(rnd() * 360))} ${String(30 + Math.floor(rnd() * 60))}% ${String(20 + Math.floor(rnd() * 60))}%)`;
  const out: Blob[] = [];
  for (let i = 0; i < n; i++) {
    const g = ctx.createLinearGradient(0, 0, w * rnd(), h);
    g.addColorStop(0, color());
    g.addColorStop(1, color());
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    for (let s = 0; s < 40; s++) {
      ctx.fillStyle = color();
      ctx.globalAlpha = 0.3 + rnd() * 0.7;
      ctx.beginPath();
      ctx.ellipse(
        rnd() * w,
        rnd() * h,
        10 + rnd() * 200,
        10 + rnd() * 200,
        rnd() * Math.PI,
        0,
        Math.PI * 2,
      );
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    out.push(await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.9 }));
  }
  return out;
}
