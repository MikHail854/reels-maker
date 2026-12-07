/**
 * Test helpers of the face step (T14): a fake {@link FaceRuntime}, fake face model files served by a
 * fake fetch, and an in-process stand-in for a module worker (Comlink over a MessageChannel).
 */
import * as Comlink from 'comlink';

import {
  type Affine,
  type AlignmentKeypoints,
  applyAffine,
  ARCFACE_TEMPLATE_112,
} from '../src/faces/alignment';
import type {
  DetectedFace,
  FaceIdentifier,
  FaceReading,
  FaceRuntime,
  SizedImage,
} from '../src/faces/analyzer';
import type { Blendshapes } from '../src/faces/expression';
import type { PixelBox } from '../src/faces/geometry';
import {
  FACE_DETECTOR_FULL_RANGE,
  FACE_LANDMARKER_V1,
  type FaceIdentityModelSpec,
  type FaceModelSpec,
  modelUrl,
  SFACE_FP32,
  sha256Hex,
} from '../src/models';

/** Blendshapes of a face with the given smile, blink and jawOpen scores (both sides equal). */
export function shapes(smile: number, blink: number, jawOpen = 0.1): Blendshapes {
  return {
    mouthSmileLeft: smile,
    mouthSmileRight: smile,
    eyeBlinkLeft: blink,
    eyeBlinkRight: blink,
    jawOpen,
  };
}

/**
 * Keypoints of an upright frontal face filling `crop` like the ArcFace template fills its 112 px
 * square (so the alignment is a pure scale + shift of the crop).
 */
export function templateKeypoints(crop: PixelBox): AlignmentKeypoints {
  const t: Affine = { a: crop.w / 112, b: 0, c: 0, d: crop.h / 112, e: crop.x, f: crop.y };
  return ARCFACE_TEMPLATE_112.map((p) => applyAffine(t, p)) as unknown as AlignmentKeypoints;
}

/**
 * A fake runtime: fixed detections; blendshapes chosen by the crop (null = no face in crop);
 * keypoints by `keypoints` (default {@link templateKeypoints} of the crop).
 */
export class FakeFaceRuntime implements FaceRuntime<SizedImage> {
  readonly crops: PixelBox[] = [];
  closed = false;

  constructor(
    private readonly faces: ReadonlyArray<DetectedFace>,
    private readonly read: (crop: PixelBox, index: number) => Blendshapes | null = () =>
      shapes(0, 0),
    private readonly keypoints: (crop: PixelBox) => AlignmentKeypoints | null = templateKeypoints,
  ) {}

  detect(): ReadonlyArray<DetectedFace> {
    return this.faces;
  }

  landmarks(_image: SizedImage, crop: PixelBox): FaceReading | null {
    this.crops.push(crop);
    const blendshapes = this.read(crop, this.crops.length - 1);
    return blendshapes === null ? null : { blendshapes, keypoints: this.keypoints(crop) };
  }

  close(): void {
    this.closed = true;
  }
}

/** Dimension of the fake identity model (any small value: the analyzer takes it from `dim`). */
export const FAKE_IDENTITY_DIM = 4;

/**
 * A fake identity model: records the transforms; the embedding of call i is `embedding(i)`
 * (default `[i + 1, 0, 0, 0]`, i.e. not normalised).
 */
export class FakeIdentifier implements FaceIdentifier<SizedImage> {
  readonly dim = FAKE_IDENTITY_DIM;
  readonly transforms: Affine[] = [];
  closed = false;

  constructor(
    private readonly embedding: (index: number) => Float32Array = (i) =>
      Float32Array.from([i + 1, 0, 0, 0]),
  ) {}

  embed(_image: SizedImage, toTemplate: Affine): Promise<Float32Array> {
    this.transforms.push(toTemplate);
    return Promise.resolve(this.embedding(this.transforms.length - 1));
  }

  close(): void {
    this.closed = true;
  }
}

/** A detection at pixel box (x, y, w, h) with score 0.9. */
export function face(x: number, y: number, w: number, h: number, score = 0.9): DetectedFace {
  return { box: { x, y, w, h }, score };
}

/** Fake model files with matching specs and a fetch that serves them below `base`. */
export async function fakeFaceModels(base: string): Promise<{
  readonly detector: FaceModelSpec;
  readonly landmarker: FaceModelSpec;
  readonly identityModel: FaceIdentityModelSpec;
  readonly fetch: typeof fetch & { calls: string[] };
}> {
  const detBytes = new TextEncoder().encode('fake detector').buffer;
  const lmBytes = new TextEncoder().encode('fake landmarker').buffer;
  const idBytes = new TextEncoder().encode('fake identity model').buffer;
  const detector = { ...FACE_DETECTOR_FULL_RANGE, sha256: await sha256Hex(detBytes) };
  const landmarker = { ...FACE_LANDMARKER_V1, sha256: await sha256Hex(lmBytes) };
  const identityModel: FaceIdentityModelSpec = {
    ...SFACE_FP32,
    sha256: await sha256Hex(idBytes),
    sizeBytes: idBytes.byteLength,
    partBytes: null,
    dim: FAKE_IDENTITY_DIM,
  };
  const files = new Map([
    [modelUrl(base, detector.file), detBytes],
    [modelUrl(base, landmarker.file), lmBytes],
    [modelUrl(base, identityModel.file), idBytes],
  ]);
  const calls: string[] = [];
  const fn = (input: RequestInfo | URL): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    calls.push(url);
    const bytes = files.get(url);
    return Promise.resolve(
      bytes === undefined ? new Response(null, { status: 404 }) : new Response(bytes.slice(0)),
    );
  };
  return { detector, landmarker, identityModel, fetch: Object.assign(fn, { calls }) };
}

/**
 * In-process stand-in for a module worker: Comlink over a MessageChannel, plus `crash()` to emit
 * the `error` event a real worker fires on an uncaught exception (same as in `pool.test.ts`).
 */
export class FakeWorker extends EventTarget {
  terminated = false;
  private readonly port: MessagePort;

  constructor(api: object) {
    super();
    const { port1, port2 } = new MessageChannel();
    Comlink.expose(api, port2);
    port1.start();
    this.port = port1;
  }

  postMessage(message: unknown, transfer: Transferable[] = []): void {
    this.port.postMessage(message, transfer);
  }

  override addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject | null,
  ): void {
    if (listener === null) return;
    if (type === 'message') this.port.addEventListener(type, listener);
    else super.addEventListener(type, listener);
  }

  override removeEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject | null,
  ): void {
    if (listener === null) return;
    if (type === 'message') this.port.removeEventListener(type, listener);
    else super.removeEventListener(type, listener);
  }

  terminate(): void {
    this.terminated = true;
    this.port.close();
  }

  crash(): void {
    this.dispatchEvent(new Event('error', { cancelable: true }));
  }
}
