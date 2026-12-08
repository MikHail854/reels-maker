import {
  AppError,
  IDENTITY_COLOR,
  type Rect,
  type SlideColor,
  type SlideMode,
} from '@trip-pack/core';

import { FIT_BACKGROUND_DARKEN } from '../constants';
import type { CubeLut } from './cubeParser';
import {
  GlProgram,
  type RenderTarget,
  checkGlError,
  contextLostError,
  createRenderTarget,
  deleteRenderTarget,
  setSampling,
} from './glUtil';
import {
  UNIT_RECT,
  basePlan,
  blurPlan,
  centeredWindow,
  fitForegroundRect,
  nestRect,
} from './layout';
import { sCurveConstants, wbSrgbScale } from './colorParams';
import {
  BLUR_FRAGMENT,
  type EnhanceSteps,
  QUAD_VERTEX,
  baseFragment,
  composeFragment,
  enhanceSteps,
  enhanceStepsKey,
  preToneSteps,
} from './shaders';

/** Everything one draw needs; the framing/colour decision comes from the Slide (prd 3.8). */
export type GlRenderParams = {
  /** Oriented source image (EXIF orientation already applied). Not closed by the renderer. */
  readonly source: ImageBitmap;
  readonly mode: SlideMode;
  /** Normalized source rect: the crop window (`crop`) or the full frame (`fit`). */
  readonly crop: Rect;
  readonly color: SlideColor;
  /** Parsed look LUT, or `null` for `natural` (prd 3.8.7). */
  readonly lut: CubeLut | null;
  /** LUT mix, normalized 0..1. */
  readonly lutIntensity: number;
  readonly widthPx: number;
  readonly heightPx: number;
};

const TEX_UNIT_IMAGE = 0;
const TEX_UNIT_BACKGROUND = 1;
const TEX_UNIT_LUT = 2;
const TEX_UNIT_BASE = 3;
const FLIP_FBO = 1;
const FLIP_CANVAS = -1;

type ComposeUniforms = {
  readonly srcRect: Rect;
  readonly fgRect: Rect;
  /** Source rect shown by the cover background (where its pixels sample the luma base). */
  readonly bgSrcRect: Rect;
  readonly color: SlideColor;
  readonly lut: CubeLut | null;
  readonly lutIntensity: number;
  readonly background: WebGLTexture | null;
  /** Blurred luma base (prd 3.20.6), `null` when the local tone step is a no-op. */
  readonly base: WebGLTexture | null;
  readonly flipY: number;
};

/** Ping-pong pair of render targets of one size (blur passes). */
type TargetPair = readonly [RenderTarget, RenderTarget];

/**
 * WebGL2 slide renderer on an OffscreenCanvas (prd 3.8): crop or fit with a blurred, darkened
 * cover background, the enhance colour of prd 3.20.6 (WB, levels, gamma, local tone on a
 * low-resolution blurred luma base, contrast, vibrance) and a 3D LUT. Draws into its canvas at the requested output
 * size; the caller reads the canvas (`transferToImageBitmap` / `convertToBlob`). One instance per
 * context; after `webglcontextlost` every call throws a context-lost `E_INTERNAL` and the owner
 * must dispose it and create a new one on a fresh canvas.
 */
export class GlSlideRenderer {
  private readonly gl: WebGL2RenderingContext;
  private readonly blur: GlProgram;
  /** Compose / base programs per prd 3.20.6 step set, compiled on first use. */
  private readonly programs = new Map<string, GlProgram>();
  private readonly vao: WebGLVertexArrayObject;
  private readonly emptyLut: WebGLTexture;
  private readonly emptyBase: WebGLTexture;
  private readonly lutTextures = new Map<CubeLut, WebGLTexture>();
  private blurTargets: TargetPair | null = null;
  private baseTargets: TargetPair | null = null;
  private lost = false;
  private disposed = false;

  private constructor(
    readonly canvas: OffscreenCanvas,
    gl: WebGL2RenderingContext,
  ) {
    this.gl = gl;
    canvas.addEventListener('webglcontextlost', this.onContextLost);
    const cleanups: Array<() => void> = [];
    try {
      cleanups.push(() => this.disposePrograms());
      this.program('compose', enhanceSteps(IDENTITY_COLOR)); // enhance off / fit background
      this.blur = new GlProgram(gl, QUAD_VERTEX, BLUR_FRAGMENT);
      cleanups.push(() => this.blur.dispose());
      this.vao = gl.createVertexArray();
      cleanups.push(() => gl.deleteVertexArray(this.vao));
      this.emptyLut = this.createLutTexture({ size: 1, data: new Float32Array([0, 0, 0]) });
      cleanups.push(() => gl.deleteTexture(this.emptyLut));
      this.emptyBase = this.createEmptyBaseTexture();
      cleanups.push(() => gl.deleteTexture(this.emptyBase));
      checkGlError(gl, 'init');
    } catch (error) {
      // Partial construction: release what was created and the context itself, then rethrow.
      canvas.removeEventListener('webglcontextlost', this.onContextLost);
      if (!gl.isContextLost()) {
        cleanups.reverse().forEach((cleanup) => cleanup());
        gl.getExtension('WEBGL_lose_context')?.loseContext();
      }
      throw error;
    }
  }

  /**
   * Creates a renderer on `canvas` (`alpha: false`, premultiplied alpha off, sRGB drawing buffer).
   *
   * @throws AppError `E_UNSUPPORTED_BROWSER` when WebGL2 is unavailable on the canvas;
   *   `E_INTERNAL` (context lost) when the new context is already lost
   */
  static create(canvas: OffscreenCanvas): GlSlideRenderer {
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      premultipliedAlpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
    });
    if (gl === null) throw new AppError('E_UNSUPPORTED_BROWSER', 'WebGL2 is unavailable');
    if (gl.isContextLost()) throw contextLostError();
    gl.drawingBufferColorSpace = 'srgb';
    return new GlSlideRenderer(canvas, gl);
  }

  /** True after the context was lost; the renderer cannot be used any more. */
  get isContextLost(): boolean {
    return this.lost || this.gl.isContextLost();
  }

  /**
   * Largest texture side the GPU accepts; bigger sources must be downscaled first.
   *
   * @throws AppError `E_INTERNAL` (context lost: `getParameter` returns `null` then)
   */
  get maxTextureSizePx(): number {
    if (this.isContextLost) throw contextLostError();
    const value: unknown = this.gl.getParameter(this.gl.MAX_TEXTURE_SIZE);
    return typeof value === 'number' ? value : 0;
  }

  /**
   * Draws one slide into the canvas, resized to `widthPx × heightPx`. The source texture lives
   * only for this call, so an idle renderer does not pin the (possibly 12 MP) source in VRAM.
   *
   * @throws AppError `E_INTERNAL` (context lost / GL failure), `E_OUT_OF_MEMORY` (GL OOM)
   */
  render(params: GlRenderParams): void {
    this.assertUsable();
    const { gl, canvas } = this;
    if (canvas.width !== params.widthPx) canvas.width = params.widthPx;
    if (canvas.height !== params.heightPx) canvas.height = params.heightPx;
    gl.bindVertexArray(this.vao);
    const sourceTexture = gl.createTexture();
    try {
      this.uploadSource(sourceTexture, params.source);
      this.drawSlide(params);
      checkGlError(gl, 'render');
    } finally {
      gl.deleteTexture(sourceTexture); // GL keeps it alive until the queued draws complete
    }
  }

  private drawSlide(params: GlRenderParams): void {
    const { gl } = this;
    const imageAspect =
      (params.crop.w * params.source.width) / (params.crop.h * params.source.height);
    const outputAspect = params.widthPx / params.heightPx;
    const isFit = params.mode === 'fit';
    const fgRect = isFit ? fitForegroundRect(imageAspect, outputAspect) : UNIT_RECT;
    const bgSrcRect = nestRect(params.crop, centeredWindow(imageAspect, outputAspect));
    const background = isFit ? this.renderBackground(params, bgSrcRect) : null;
    const outputPxPerSourcePx = (fgRect.w * params.widthPx) / (params.crop.w * params.source.width);
    // prd 3.20.6: shadows = highlights = 0 → the local tone factor is exactly 1, no base pass
    const base = enhanceSteps(params.color).localTone
      ? this.renderBase(params.source, params.color, outputPxPerSourcePx)
      : null;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, params.widthPx, params.heightPx);
    this.drawCompose({
      srcRect: params.crop,
      fgRect,
      bgSrcRect,
      color: params.color,
      lut: params.lut,
      lutIntensity: params.lut === null ? 0 : params.lutIntensity,
      background,
      base,
      flipY: FLIP_CANVAS,
    });
  }

  /** Releases every GL resource and the context itself. Idempotent. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const { gl } = this;
    this.canvas.removeEventListener('webglcontextlost', this.onContextLost);
    if (!gl.isContextLost()) {
      this.disposePrograms();
      this.blur.dispose();
      gl.deleteVertexArray(this.vao);
      gl.deleteTexture(this.emptyLut);
      gl.deleteTexture(this.emptyBase);
      this.lutTextures.forEach((t) => gl.deleteTexture(t));
      this.blurTargets?.forEach((t) => deleteRenderTarget(gl, t));
      this.baseTargets?.forEach((t) => deleteRenderTarget(gl, t));
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    }
    this.lutTextures.clear();
    this.blurTargets = null;
    this.baseTargets = null;
  }

  // No preventDefault(): this canvas is never restored, the owner recreates the renderer.
  private readonly onContextLost = (): void => {
    this.lost = true;
  };

  private assertUsable(): void {
    if (this.disposed) throw new AppError('E_INTERNAL', 'Renderer is disposed');
    if (this.isContextLost) throw contextLostError();
  }

  private uploadSource(texture: WebGLTexture, source: ImageBitmap): void {
    const { gl } = this;
    gl.activeTexture(gl.TEXTURE0 + TEX_UNIT_IMAGE);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    // The UNPACK_* flags below are ignored for ImageBitmap sources (the WebGL spec uses the
    // bitmap's own state); they are set only to document the expectation. Colour-space conversion
    // and premultiplication are decided by the caller's createImageBitmap options.
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); // row 0 = top (see quad.glsl)
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.generateMipmap(gl.TEXTURE_2D); // trilinear minification of 12 MP sources
    setSampling(gl, gl.TEXTURE_2D, true);
    checkGlError(gl, 'upload');
  }

  /** prd 3.8.5: cover-scaled copy at reduced resolution, separable Gaussian blur (H then V). */
  private renderBackground(params: GlRenderParams, bgSrcRect: Rect): WebGLTexture {
    const { gl } = this;
    const plan = blurPlan(params.widthPx, params.heightPx);
    this.blurTargets = this.ensureTargets(this.blurTargets, plan.widthPx, plan.heightPx);
    const [a, b] = this.blurTargets;
    gl.viewport(0, 0, plan.widthPx, plan.heightPx);
    gl.bindFramebuffer(gl.FRAMEBUFFER, a.framebuffer);
    this.drawCompose({
      srcRect: bgSrcRect,
      fgRect: UNIT_RECT,
      bgSrcRect,
      color: IDENTITY_COLOR, // graded once, in the final pass (same colour as the photo, prd 3.20.6)
      lut: null,
      lutIntensity: 0,
      background: null,
      base: null,
      flipY: FLIP_FBO,
    });
    this.blurTwoPass(a, b, plan.sigmaPx, plan.sigmaPx);
    return a.texture;
  }

  /**
   * prd 3.20.6 luma base: the whole source frame at 1/16 of its output resolution, coloured up to
   * gamma (WB, levels, gamma — the values the local tone step sees), reduced to Rec.709 luma and
   * Gaussian-blurred (σ = 2 % of the long side). Sampled with LINEAR filtering (bilinear up).
   */
  private renderBase(
    source: ImageBitmap,
    color: SlideColor,
    outputPxPerSourcePx: number,
  ): WebGLTexture {
    const { gl } = this;
    const base = this.program('base', enhanceSteps(color));
    const plan = basePlan(source.width, source.height, outputPxPerSourcePx);
    this.baseTargets = this.ensureTargets(this.baseTargets, plan.widthPx, plan.heightPx);
    const [a, b] = this.baseTargets;
    gl.viewport(0, 0, plan.widthPx, plan.heightPx);
    gl.bindFramebuffer(gl.FRAMEBUFFER, a.framebuffer);
    base.use();
    gl.uniform1f(base.uniform('u_flipY'), FLIP_FBO);
    gl.uniform1i(base.uniform('u_image'), TEX_UNIT_IMAGE);
    this.setColorUniforms(base, color);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    this.blurTwoPass(a, b, plan.sigmaXPx, plan.sigmaYPx);
    return a.texture;
  }

  /** Separable Gaussian blur of `a` (H into `b`, then V back into `a`); σ in texels per axis. */
  private blurTwoPass(a: RenderTarget, b: RenderTarget, sigmaXPx: number, sigmaYPx: number): void {
    this.drawBlur(a, b, [1 / a.widthPx, 0], sigmaXPx);
    this.drawBlur(b, a, [0, 1 / a.heightPx], sigmaYPx);
  }

  private drawBlur(
    from: RenderTarget,
    to: RenderTarget,
    step: readonly [number, number],
    sigmaPx: number,
  ): void {
    const { gl, blur } = this;
    gl.bindFramebuffer(gl.FRAMEBUFFER, to.framebuffer);
    blur.use();
    gl.activeTexture(gl.TEXTURE0 + TEX_UNIT_BACKGROUND);
    gl.bindTexture(gl.TEXTURE_2D, from.texture);
    gl.uniform1i(blur.uniform('u_src'), TEX_UNIT_BACKGROUND);
    gl.uniform2f(blur.uniform('u_step'), step[0], step[1]);
    gl.uniform1f(blur.uniform('u_sigma'), sigmaPx);
    gl.uniform1f(blur.uniform('u_flipY'), FLIP_FBO);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  private drawCompose(u: ComposeUniforms): void {
    const { gl } = this;
    const compose = this.program('compose', enhanceSteps(u.color));
    compose.use();
    gl.uniform1f(compose.uniform('u_flipY'), u.flipY);
    gl.uniform4f(compose.uniform('u_srcRect'), u.srcRect.x, u.srcRect.y, u.srcRect.w, u.srcRect.h);
    gl.uniform4f(compose.uniform('u_fgRect'), u.fgRect.x, u.fgRect.y, u.fgRect.w, u.fgRect.h);
    const bg = u.bgSrcRect;
    gl.uniform4f(compose.uniform('u_bgSrcRect'), bg.x, bg.y, bg.w, bg.h);
    this.setColorUniforms(compose, u.color);
    gl.activeTexture(gl.TEXTURE0 + TEX_UNIT_BASE);
    gl.bindTexture(gl.TEXTURE_2D, u.base ?? this.emptyBase);
    gl.uniform1i(compose.uniform('u_base'), TEX_UNIT_BASE);
    gl.uniform1f(compose.uniform('u_useBackground'), u.background === null ? 0 : 1);
    gl.uniform1f(compose.uniform('u_backgroundBrightness'), 1 - FIT_BACKGROUND_DARKEN);
    gl.uniform1i(compose.uniform('u_image'), TEX_UNIT_IMAGE);
    gl.activeTexture(gl.TEXTURE0 + TEX_UNIT_BACKGROUND);
    gl.bindTexture(gl.TEXTURE_2D, u.background);
    gl.uniform1i(compose.uniform('u_background'), TEX_UNIT_BACKGROUND);
    gl.activeTexture(gl.TEXTURE0 + TEX_UNIT_LUT);
    gl.bindTexture(gl.TEXTURE_3D, u.lut === null ? this.emptyLut : this.lutTexture(u.lut));
    gl.uniform1i(compose.uniform('u_lut'), TEX_UNIT_LUT);
    gl.uniform1f(compose.uniform('u_lutSize'), u.lut?.size ?? 1);
    gl.uniform1f(compose.uniform('u_lutIntensity'), u.lutIntensity);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /**
   * The compose or base program compiled for `steps` (cached; prd 3.20.6 steps with identity
   * parameters are left out of the shader).
   *
   * @throws AppError `E_INTERNAL` (compile/link failure, context lost)
   */
  private program(kind: 'compose' | 'base', steps: EnhanceSteps): GlProgram {
    const used = kind === 'base' ? preToneSteps(steps) : steps;
    const key = `${kind}:${enhanceStepsKey(used)}`;
    let program = this.programs.get(key);
    if (program === undefined) {
      const fragment = kind === 'base' ? baseFragment(used) : composeFragment(used);
      program = new GlProgram(this.gl, QUAD_VERTEX, fragment);
      this.programs.set(key, program);
    }
    return program;
  }

  private disposePrograms(): void {
    this.programs.forEach((p) => p.dispose());
    this.programs.clear();
  }

  /** SlideColor v2 uniforms of color.glsl (prd 3.20.2 parameters, applied as prd 3.20.6). */
  private setColorUniforms(program: GlProgram, color: SlideColor): void {
    const { gl } = this;
    const [r, g, b] = color.wbGain;
    gl.uniform3f(program.uniform('u_wbGain'), r, g, b);
    gl.uniform3f(program.uniform('u_wbSrgbScale'), wbSrgbScale(r), wbSrgbScale(g), wbSrgbScale(b));
    gl.uniform1f(program.uniform('u_black'), color.black);
    gl.uniform1f(program.uniform('u_white'), color.white);
    gl.uniform1f(program.uniform('u_gamma'), color.gamma);
    gl.uniform1f(program.uniform('u_shadows'), color.shadows);
    gl.uniform1f(program.uniform('u_highlights'), color.highlights);
    gl.uniform1f(program.uniform('u_contrast'), color.contrast);
    gl.uniform1f(program.uniform('u_pivot'), color.pivot);
    const curve = sCurveConstants(color.pivot);
    gl.uniform1f(program.uniform('u_sCurveLow'), curve.low);
    gl.uniform1f(program.uniform('u_sCurveScale'), curve.scale);
    gl.uniform1f(program.uniform('u_vibrance'), color.vibrance);
  }

  /**
   * Returns `current` when it already has the plan's size, else frees it (clearing its cache
   * field) and allocates a new pair, which the caller stores. Nothing leaks when allocation fails.
   */
  private ensureTargets(current: TargetPair | null, widthPx: number, heightPx: number): TargetPair {
    if (current?.[0].widthPx === widthPx && current[0].heightPx === heightPx) {
      return current;
    }
    if (current !== null) this.releaseTargets(current);
    const first = createRenderTarget(this.gl, widthPx, heightPx);
    let second: RenderTarget;
    try {
      second = createRenderTarget(this.gl, widthPx, heightPx);
    } catch (error) {
      deleteRenderTarget(this.gl, first);
      throw error;
    }
    return [first, second] as const;
  }

  /** Deletes a cached pair and clears whichever cache field references it. */
  private releaseTargets(pair: TargetPair): void {
    pair.forEach((t) => deleteRenderTarget(this.gl, t));
    if (this.blurTargets === pair) this.blurTargets = null;
    if (this.baseTargets === pair) this.baseTargets = null;
  }

  /** The LUT as an RGB16F `TEXTURE_3D`, uploaded once per parsed LUT and cached. */
  private lutTexture(lut: CubeLut): WebGLTexture {
    const cached = this.lutTextures.get(lut);
    if (cached !== undefined) return cached;
    const texture = this.createLutTexture(lut);
    this.lutTextures.set(lut, texture);
    return texture;
  }

  /** 1×1 base bound when the local tone step is a no-op (its value is then unused). */
  private createEmptyBaseTexture(): WebGLTexture {
    const { gl } = this;
    const texture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + TEX_UNIT_BASE);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, 1, 1);
    const pixel = new Uint8Array([128, 128, 128, 255]);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
    setSampling(gl, gl.TEXTURE_2D, false);
    return texture;
  }

  private createLutTexture(lut: CubeLut): WebGLTexture {
    const { gl } = this;
    const texture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + TEX_UNIT_LUT);
    gl.bindTexture(gl.TEXTURE_3D, texture);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    const n = lut.size;
    try {
      gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGB16F, n, n, n, 0, gl.RGB, gl.FLOAT, lut.data);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
      setSampling(gl, gl.TEXTURE_3D, false);
      checkGlError(gl, 'lut upload');
    } catch (e) {
      // Not cached on failure: free it so a retry on the next render does not leak another 33³ texture.
      gl.deleteTexture(texture);
      throw e;
    }
    return texture;
  }
}
