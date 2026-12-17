/**
 * Test doubles: a WebCodecs `VideoDecoder` that emits solid-colour real `VideoFrame`s (headless
 * Chromium has no HEVC), and a libheif `Worker` driven by a callback. Both record what they create
 * so tests can assert that every frame / worker is released.
 */
import type { VideoDecoderClass } from '../../src/hevcDecode';
import type { HeicWorkerRequest } from '../../src/heicProtocol';

const CSS: Readonly<Record<string, string>> = { R: '#f00', G: '#0f0', B: '#00f', W: '#fff' };

/** Behaviour of {@link fakeVideoDecoder}. */
export type FakeDecoderSpec = {
  /** `isConfigSupported` answer; `'reject'` makes it reject. */
  readonly supported?: boolean | 'reject';
  /** Colour class of the frame for chunk `index` (default: R, G, B, W, …). */
  readonly colors?: ReadonlyArray<string>;
  readonly frameSizePx?: number;
  /** Draws over the solid colour of every frame (fine detail for downscale tests). */
  readonly paint?: (ctx: OffscreenCanvasRenderingContext2D, sizePx: number) => void;
  /**
   * `'error'`: report a decode error; `'hang'`: never output and never flush;
   * `'stallThenError'`: queue grows without dequeue, then the decoder reports an error once 5
   * chunks are queued.
   */
  readonly mode?: 'ok' | 'error' | 'hang' | 'stallThenError';
  /** Output frames for chunks `< errorAfter`, then report a decode error. */
  readonly errorAfter?: number;
  /** Output frames for chunks `< hangAfter`, then never output again and never flush. */
  readonly hangAfter?: number;
};

/** A fake `VideoDecoder` class plus the frames and decoders it created. */
export type FakeDecoder = {
  readonly Decoder: VideoDecoderClass;
  readonly frames: VideoFrame[];
  readonly decoders: Array<{ state: string }>;
  /** Resolves when the first decoder is configured (the decode timeout is armed by then). */
  readonly whenConfigured: Promise<void>;
};

export function fakeVideoDecoder(spec: FakeDecoderSpec = {}): FakeDecoder {
  const frames: VideoFrame[] = [];
  const decoders: Array<{ state: string }> = [];
  const colors = spec.colors ?? ['R', 'G', 'B', 'W'];
  const size = spec.frameSizePx ?? 64;
  let configured: () => void = () => undefined;
  const whenConfigured = new Promise<void>((r) => {
    configured = r;
  });
  const hangs = (index: number): boolean =>
    spec.mode === 'hang' || (spec.hangAfter !== undefined && index >= spec.hangAfter);
  class Fake extends EventTarget {
    state = 'unconfigured';
    decodeQueueSize = 0;
    private readonly pending: Array<Promise<void>> = [];
    private hang: Promise<void> | null = null;

    constructor(private readonly init: VideoDecoderInit) {
      super();
      decoders.push(this);
    }

    static isConfigSupported(config: VideoDecoderConfig): Promise<VideoDecoderSupport> {
      if (spec.supported === 'reject') return Promise.reject(new TypeError('bad config'));
      return Promise.resolve({ supported: spec.supported ?? true, config });
    }

    configure(): void {
      this.state = 'configured';
      configured();
    }

    decode(chunk: EncodedVideoChunk): void {
      if (hangs(chunk.timestamp)) {
        this.hang ??= new Promise<void>(() => undefined);
        return;
      }
      if (spec.mode === 'stallThenError') {
        this.decodeQueueSize++;
        if (this.decodeQueueSize === 5) {
          setTimeout(() => this.init.error(new DOMException('Decoding error', 'EncodingError')), 0);
        }
        return;
      }
      this.pending.push(
        Promise.resolve().then(() => {
          if (this.state === 'closed') return;
          if (
            spec.mode === 'error' ||
            (spec.errorAfter !== undefined && chunk.timestamp >= spec.errorAfter)
          ) {
            this.init.error(new DOMException('Decoding error', 'EncodingError'));
            return;
          }
          const canvas = new OffscreenCanvas(size, size);
          const ctx = canvas.getContext('2d');
          if (!ctx) throw new Error('2d context unavailable');
          ctx.fillStyle = CSS[colors[chunk.timestamp % colors.length] ?? 'R'] ?? '#000';
          ctx.fillRect(0, 0, size, size);
          spec.paint?.(ctx, size);
          const frame = new VideoFrame(canvas, { timestamp: chunk.timestamp });
          frames.push(frame);
          this.init.output(frame);
        }),
      );
    }

    async flush(): Promise<void> {
      if (spec.mode === 'hang') this.hang ??= new Promise<void>(() => undefined);
      await Promise.all(this.pending);
      if (this.hang) await this.hang;
      if (this.state === 'closed') throw new DOMException('closed', 'AbortError');
    }

    close(): void {
      this.state = 'closed';
    }
  }
  return { Decoder: Fake as unknown as VideoDecoderClass, frames, decoders, whenConfigured };
}

/** True when a VideoFrame was closed. */
export function isClosedFrame(frame: VideoFrame): boolean {
  return frame.format === null && frame.codedWidth === 0;
}

/** How a {@link FakeWorker} answers a request. */
export type FakeWorkerReply =
  | { readonly bitmap: ImageBitmap }
  | { readonly error: unknown }
  | 'crash'
  | 'messageerror'
  | 'never';

/** Options of {@link FakeWorker}. */
export type FakeWorkerOptions = {
  /** Deliver replies even after `terminate()` (a reply already in flight). */
  readonly deliverAfterTerminate?: boolean;
  /** `postMessage` throws (e.g. DataCloneError). */
  readonly postThrows?: boolean;
};

/** A Worker stand-in for the libheif pool. */
export class FakeWorker extends EventTarget {
  terminated = false;
  readonly requests: HeicWorkerRequest[] = [];

  constructor(
    private readonly reply: (req: HeicWorkerRequest) => FakeWorkerReply | Promise<FakeWorkerReply>,
    private readonly options: FakeWorkerOptions = {},
  ) {
    super();
  }

  postMessage(message: HeicWorkerRequest): void {
    if (this.options.postThrows === true) throw new DOMException('no', 'DataCloneError');
    this.requests.push(message);
    void Promise.resolve(this.reply(message)).then((r) => {
      if ((this.terminated && this.options.deliverAfterTerminate !== true) || r === 'never') return;
      if (r === 'crash') {
        this.dispatchEvent(new ErrorEvent('error', { message: 'boom' }));
        return;
      }
      if (r === 'messageerror') {
        this.dispatchEvent(new MessageEvent('messageerror'));
        return;
      }
      const data =
        'bitmap' in r
          ? { type: 'decoded', id: message.id, bitmap: r.bitmap }
          : { type: 'failed', id: message.id, error: r.error };
      this.dispatchEvent(new MessageEvent('message', { data }));
    });
  }

  terminate(): void {
    this.terminated = true;
  }
}

/** Small real bitmap for fake replies. */
export function tinyBitmap(widthPx = 4, heightPx = 4): Promise<ImageBitmap> {
  return createImageBitmap(new ImageData(widthPx, heightPx));
}
