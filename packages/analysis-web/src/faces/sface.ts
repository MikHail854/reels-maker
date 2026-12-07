/**
 * {@link FaceIdentifier} on the OpenCV Zoo SFace model (Apache-2.0; prd 3.16.3) with ONNX Runtime
 * Web (WASM EP only, planning §3), worker-side, browser only.
 *
 * The face is warped onto a 112×112 `OffscreenCanvas` with the similarity transform of
 * `alignment.ts` (bilinear, `imageSmoothingQuality: 'high'` so a large face is not aliased when it is
 * shrunk; the border outside the source is black like OpenCV's `warpAffine`), read back as RGBA and
 * fed as RGB 0..255 NCHW (`identityInput`). One session per worker; runs are serialized by the
 * caller (one image at a time per worker).
 */
import { AppError } from '@trip-pack/core';

import type { OrtRuntime, OrtSessionLike, OrtTensorLike } from '../embedding/embedder';
import type { FaceIdentityModelSpec } from '../models';
import { type Affine, identityInput } from './alignment';
import type { FaceIdentifier } from './analyzer';
import { FACE_IDENTITY_INPUT_PX } from './constants';
import type { FaceImage } from './mediapipe';

function floats(t: OrtTensorLike): Float32Array {
  if (t.data instanceof Float32Array) return Float32Array.from(t.data);
  throw new AppError('E_INTERNAL', `Unsupported identity tensor type ${t.type}`);
}

function warpContext(): OffscreenCanvasRenderingContext2D {
  const side = FACE_IDENTITY_INPUT_PX;
  const ctx = new OffscreenCanvas(side, side).getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('2d context unavailable');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  return ctx;
}

/** RGBA pixels of the 112×112 aligned face crop. */
function alignedPixels(
  ctx: OffscreenCanvasRenderingContext2D,
  image: FaceImage,
  t: Affine,
): Uint8ClampedArray {
  const side = FACE_IDENTITY_INPUT_PX;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, side, side);
  ctx.setTransform(t.a, t.b, t.c, t.d, t.e, t.f);
  ctx.drawImage(image, 0, 0);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  return ctx.getImageData(0, 0, side, side).data;
}

async function checkedSession(
  runtime: OrtRuntime,
  model: Uint8Array,
  spec: FaceIdentityModelSpec,
): Promise<OrtSessionLike> {
  const session = await runtime.createSession(model);
  if (
    !session.inputNames.includes(spec.inputName) ||
    !session.outputNames.includes(spec.outputName)
  ) {
    await session.release();
    throw new AppError(
      'E_MODEL_LOAD_FAILED',
      `${spec.id}: graph lacks ${spec.inputName} → ${spec.outputName}`,
      { details: { asset: spec.id, reason: 'session' } },
    );
  }
  return session;
}

/**
 * Creates the SFace identifier from the verified model bytes.
 *
 * @throws AppError `E_MODEL_LOAD_FAILED` for a graph without the expected input/output; whatever
 *   the runtime throws otherwise (the loader maps it to `E_MODEL_LOAD_FAILED`)
 */
export async function createSFaceIdentifier(
  runtime: OrtRuntime,
  model: Uint8Array,
  spec: FaceIdentityModelSpec,
): Promise<FaceIdentifier<FaceImage>> {
  const session = await checkedSession(runtime, model, spec);
  const ctx = warpContext();
  const side = FACE_IDENTITY_INPUT_PX;
  return {
    dim: spec.dim,
    async embed(image, toTemplate) {
      const input = identityInput(alignedPixels(ctx, image, toTemplate));
      const tensor = runtime.createTensor(input, [1, 3, side, side]);
      try {
        const out = (await session.run({ [spec.inputName]: tensor }))[spec.outputName];
        if (out === undefined)
          throw new AppError('E_INTERNAL', `Missing output ${spec.outputName}`);
        try {
          return floats(out);
        } finally {
          out.dispose?.();
        }
      } finally {
        tensor.dispose?.();
      }
    },
    close() {
      session.release().catch(() => undefined);
    },
  };
}
