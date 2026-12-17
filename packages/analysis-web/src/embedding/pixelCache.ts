import type { ClipCache } from '../cache';
import type { RgbaPixels } from './preprocess';

/** Hash the exact decoded input. Different shapes must not share a vector. */
async function pixelKey({ width, height, data }: RgbaPixels): Promise<string> {
  const bytes =
    data.buffer instanceof ArrayBuffer
      ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
      : new Uint8Array(data);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const hex = Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${width}x${height}:${hex}`;
}

function valid(vector: Float32Array | null, dim: number): vector is Float32Array {
  if (!vector || vector.length !== dim) return false;
  let norm = 0;
  for (const v of vector) norm += v * v;
  return Math.abs(norm - 1) < 0.0001;
}

/** Optional acceleration only. Failures disable this cache, never the model or primary cache. */
export class PixelCache {
  private enabled = true;
  private readonly pending = new Map<string, Promise<{ vector: Float32Array; hit: boolean }>>();
  constructor(private readonly storage: ClipCache) {}

  async embed(image: RgbaPixels, dim: number, infer: () => Promise<Float32Array>) {
    if (!this.enabled) return { vector: await infer(), hit: false };
    let key: string;
    try {
      key = await pixelKey(image);
    } catch {
      this.close();
      return { vector: await infer(), hit: false };
    }
    const id = String(dim) + ':' + key;
    const running = this.pending.get(id);
    if (running) {
      const { vector } = await running;
      return { vector: vector.slice(), hit: true };
    }
    const work = this.lookup(key, dim, infer);
    this.pending.set(id, work);
    try {
      return await work;
    } finally {
      this.pending.delete(id);
    }
  }

  private async lookup(key: string, dim: number, infer: () => Promise<Float32Array>) {
    try {
      const vector = await this.storage.get(key);
      if (valid(vector, dim)) return { vector, hit: true };
    } catch {
      this.close();
    }
    const vector = await infer();
    if (this.enabled && valid(vector, dim)) {
      try {
        await this.storage.put(key, vector);
      } catch {
        this.close();
      }
    }
    return { vector, hit: false };
  }

  close(): void {
    if (!this.enabled) return;
    this.enabled = false;
    this.storage.close();
  }
}
