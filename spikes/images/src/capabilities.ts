/** Capability matrix (main thread). Feature detection only — never UA sniffing. */
import { buildExifApp1, withExif } from './exifWriter';

export type Capabilities = Record<string, string | number | boolean | null>;

type CodecProbe = { label: string; codec: string; codedWidth: number; codedHeight: number };

const DECODE_PROBES: ReadonlyArray<CodecProbe> = [
  {
    label: 'decode H.264 Baseline 1080p',
    codec: 'avc1.42E028',
    codedWidth: 1920,
    codedHeight: 1080,
  },
  { label: 'decode H.264 High 1080p', codec: 'avc1.640028', codedWidth: 1920, codedHeight: 1080 },
  { label: 'decode H.264 High 4K', codec: 'avc1.640033', codedWidth: 3840, codedHeight: 2160 },
  {
    label: 'decode HEVC Main 1080p',
    codec: 'hvc1.1.6.L123.B0',
    codedWidth: 1920,
    codedHeight: 1080,
  },
  {
    label: 'decode HEVC Main10 4K (iPhone HDR)',
    codec: 'hvc1.2.4.L153.B0',
    codedWidth: 3840,
    codedHeight: 2160,
  },
];

async function videoDecodeProbes(out: Capabilities): Promise<void> {
  for (const p of DECODE_PROBES) {
    if (typeof VideoDecoder === 'undefined') {
      out[p.label] = false;
      continue;
    }
    const r = await VideoDecoder.isConfigSupported(p).catch(() => null);
    out[p.label] = r?.supported ?? false;
  }
  if (typeof VideoEncoder !== 'undefined') {
    const r = await VideoEncoder.isConfigSupported({
      codec: 'avc1.640028',
      width: 1080,
      height: 1920,
      bitrate: 10_000_000,
      framerate: 30,
    }).catch(() => null);
    out['encode H.264 High 1080×1920'] = r?.supported ?? false;
    const h = await VideoEncoder.isConfigSupported({
      codec: 'hvc1.1.6.L123.B0',
      width: 1920,
      height: 1080,
      bitrate: 8_000_000,
      framerate: 30,
    }).catch(() => null);
    out['encode HEVC Main 1080p'] = h?.supported ?? false;
  }
}

async function imageDecoderProbes(out: Capabilities): Promise<void> {
  const ID = (globalThis as { ImageDecoder?: { isTypeSupported(t: string): Promise<boolean> } })
    .ImageDecoder;
  out.ImageDecoder = ID !== undefined;
  for (const t of ['image/jpeg', 'image/webp', 'image/heic', 'image/heif', 'image/avif']) {
    out[`ImageDecoder ${t}`] = ID ? await ID.isTypeSupported(t).catch(() => false) : false;
  }
}

/** Tiny 8×4 JPEG with EXIF Orientation 6 → shown as 4×8 when orientation is applied. */
async function orientationProbes(out: Capabilities): Promise<void> {
  try {
    const c = new OffscreenCanvas(8, 4);
    const ctx = c.getContext('2d');
    if (!ctx) throw new Error('no 2d');
    ctx.fillStyle = '#c33';
    ctx.fillRect(0, 0, 8, 4);
    const jpeg = await withExif(
      await c.convertToBlob({ type: 'image/jpeg' }),
      buildExifApp1({ orientation: 6, widthPx: 8, heightPx: 4, thumbnail: null }),
    );
    const dims = async (opts?: ImageBitmapOptions): Promise<string> => {
      const b = await createImageBitmap(jpeg, opts);
      const s = `${b.width}×${b.height}`;
      b.close();
      return s;
    };
    out['orientation: default'] = await dims();
    out["orientation: 'from-image'"] = await dims({ imageOrientation: 'from-image' });
    out["orientation: 'none'"] = await dims({ imageOrientation: 'none' });
    // If resizeWidth refers to the oriented output we get 2×4; if to the stored image, 2×1 rotated → 1×2.
    out['resize+from-image (resizeWidth=2)'] = await dims({
      imageOrientation: 'from-image',
      resizeWidth: 2,
    });
  } catch (e) {
    out['orientation probes'] = `failed: ${String(e)}`;
  }
}

async function canvasProbes(out: Capabilities): Promise<void> {
  out.OffscreenCanvas = typeof OffscreenCanvas !== 'undefined';
  if (typeof OffscreenCanvas === 'undefined') return;
  const c = new OffscreenCanvas(4, 4);
  c.getContext('2d')?.fillRect(0, 0, 4, 4);
  for (const t of ['image/jpeg', 'image/webp']) {
    const b = await c.convertToBlob({ type: t, quality: 0.9 }).catch(() => null);
    out[`convertToBlob ${t}`] = b?.type === t;
  }
  try {
    const b = await createImageBitmap(new ImageData(4, 4), {
      resizeWidth: 2,
      resizeQuality: 'medium',
    });
    out['createImageBitmap resize'] = b.width === 2;
    b.close();
  } catch {
    out['createImageBitmap resize'] = false;
  }
  const gl = new OffscreenCanvas(1, 1).getContext('webgl2');
  out.WebGL2 = gl !== null;
  out.EXT_color_buffer_float = gl ? gl.getExtension('EXT_color_buffer_float') !== null : false;
  gl?.getExtension('WEBGL_lose_context')?.loseContext();
}

export async function detectCapabilities(): Promise<Capabilities> {
  const nav = navigator as Navigator & { deviceMemory?: number };
  const w = window as unknown as Record<string, unknown>;
  const perf = performance as Performance & {
    memory?: unknown;
    measureUserAgentSpecificMemory?: unknown;
  };
  const out: Capabilities = {
    userAgent: navigator.userAgent,
    crossOriginIsolated: window.crossOriginIsolated,
    hardwareConcurrency: navigator.hardwareConcurrency,
    deviceMemoryGB: nav.deviceMemory ?? null,
    'input webkitdirectory': 'webkitdirectory' in document.createElement('input'),
    showDirectoryPicker: typeof w.showDirectoryPicker === 'function',
    showSaveFilePicker: typeof w.showSaveFilePicker === 'function',
    'OPFS navigator.storage.getDirectory': typeof navigator.storage?.getDirectory === 'function',
    CompressionStream: typeof CompressionStream !== 'undefined',
    measureUserAgentSpecificMemory: typeof perf.measureUserAgentSpecificMemory === 'function',
    'performance.memory': perf.memory !== undefined,
    VideoDecoder: typeof VideoDecoder !== 'undefined',
    VideoEncoder: typeof VideoEncoder !== 'undefined',
    AudioEncoder: typeof AudioEncoder !== 'undefined',
  };
  await canvasProbes(out);
  await orientationProbes(out);
  await imageDecoderProbes(out);
  await videoDecodeProbes(out);
  return out;
}
