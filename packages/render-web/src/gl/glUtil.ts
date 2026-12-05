import { AppError } from '@trip-pack/core';

/** Reason in `details.reason` of the error raised when the WebGL context is lost mid-render. */
export const CONTEXT_LOST_REASON = 'webgl_context_lost';

/** `E_INTERNAL` for a lost WebGL context (the caller may recreate the renderer and retry). */
export function contextLostError(): AppError {
  return new AppError('E_INTERNAL', 'WebGL context lost', {
    details: { reason: CONTEXT_LOST_REASON },
  });
}

/** True for the error produced by {@link contextLostError}. */
export function isContextLostError(error: unknown): boolean {
  return error instanceof AppError && error.details?.reason === CONTEXT_LOST_REASON;
}

/** Minimal slice of the GL API used by {@link checkGlError} (eases testing). */
export type GlErrorSource = Pick<
  WebGL2RenderingContext,
  'getError' | 'isContextLost' | 'NO_ERROR' | 'OUT_OF_MEMORY' | 'CONTEXT_LOST_WEBGL'
>;

/**
 * Throws if the GL error flag is set or the context is lost: a lost context (`CONTEXT_LOST_WEBGL`
 * or `isContextLost()`) → {@link contextLostError} so the owner can retry on a fresh canvas;
 * `OUT_OF_MEMORY` → `E_OUT_OF_MEMORY` (prd §4); anything else → `E_INTERNAL` with the GL error
 * code in `details.glError`.
 */
export function checkGlError(gl: GlErrorSource, stage: string): void {
  const error = gl.getError();
  if (error === gl.CONTEXT_LOST_WEBGL || gl.isContextLost()) throw contextLostError();
  if (error === gl.NO_ERROR) return;
  if (error === gl.OUT_OF_MEMORY) {
    throw new AppError('E_OUT_OF_MEMORY', `WebGL out of memory (${stage})`, {
      details: { stage, glError: error },
    });
  }
  throw new AppError('E_INTERNAL', `WebGL error ${error} (${stage})`, {
    details: { stage, glError: error },
  });
}

function compileShader(gl: WebGL2RenderingContext, type: GLenum, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (shader === null) throw contextLostError();
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!(gl.getShaderParameter(shader, gl.COMPILE_STATUS) as boolean) && !gl.isContextLost()) {
    const log = gl.getShaderInfoLog(shader) ?? '';
    gl.deleteShader(shader);
    throw new AppError('E_INTERNAL', 'Shader compile failed', { details: { log } });
  }
  return shader;
}

/** Linked program with cached uniform locations. */
export class GlProgram {
  readonly program: WebGLProgram;
  private readonly locations = new Map<string, WebGLUniformLocation | null>();

  constructor(
    private readonly gl: WebGL2RenderingContext,
    vertexSource: string,
    fragmentSource: string,
  ) {
    const vs = compileShader(gl, gl.VERTEX_SHADER, vertexSource);
    let fs: WebGLShader;
    try {
      fs = compileShader(gl, gl.FRAGMENT_SHADER, fragmentSource);
    } catch (error) {
      gl.deleteShader(vs);
      throw error;
    }
    const program = gl.createProgram();
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!(gl.getProgramParameter(program, gl.LINK_STATUS) as boolean) && !gl.isContextLost()) {
      const log = gl.getProgramInfoLog(program) ?? '';
      gl.deleteProgram(program);
      throw new AppError('E_INTERNAL', 'Shader link failed', { details: { log } });
    }
    this.program = program;
  }

  use(): void {
    this.gl.useProgram(this.program);
  }

  uniform(name: string): WebGLUniformLocation | null {
    if (!this.locations.has(name)) {
      this.locations.set(name, this.gl.getUniformLocation(this.program, name));
    }
    return this.locations.get(name) ?? null;
  }

  dispose(): void {
    this.gl.deleteProgram(this.program);
  }
}

/** RGBA8 render target (texture + framebuffer), LINEAR filtered, clamped. */
export type RenderTarget = {
  readonly texture: WebGLTexture;
  readonly framebuffer: WebGLFramebuffer;
  readonly widthPx: number;
  readonly heightPx: number;
};

/** Sets LINEAR (optionally mipmapped) filtering and CLAMP_TO_EDGE on the bound `target`. */
export function setSampling(gl: WebGL2RenderingContext, target: GLenum, mipmaps: boolean): void {
  gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, mipmaps ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
  gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(target, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(target, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(target, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
}

/**
 * Texture unit used only to create textures, so allocating one never replaces a texture bound for
 * sampling on another unit.
 */
export const SCRATCH_TEXTURE_UNIT = 7;

/**
 * Allocates an RGBA8 render target of the given size (binds on {@link SCRATCH_TEXTURE_UNIT}).
 * Nothing is leaked when it fails: the texture and framebuffer are deleted before throwing.
 */
export function createRenderTarget(
  gl: WebGL2RenderingContext,
  widthPx: number,
  heightPx: number,
): RenderTarget {
  const texture = gl.createTexture();
  gl.activeTexture(gl.TEXTURE0 + SCRATCH_TEXTURE_UNIT);
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, widthPx, heightPx);
  setSampling(gl, gl.TEXTURE_2D, false);
  const framebuffer = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
  const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  if (status !== gl.FRAMEBUFFER_COMPLETE && !gl.isContextLost()) {
    gl.deleteFramebuffer(framebuffer);
    gl.deleteTexture(texture);
    checkGlError(gl, 'render target');
    throw new AppError('E_INTERNAL', 'Incomplete framebuffer', { details: { status } });
  }
  return { texture, framebuffer, widthPx, heightPx };
}

/** Deletes a render target. */
export function deleteRenderTarget(gl: WebGL2RenderingContext, target: RenderTarget): void {
  gl.deleteFramebuffer(target.framebuffer);
  gl.deleteTexture(target.texture);
}
