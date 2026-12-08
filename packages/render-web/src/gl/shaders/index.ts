// eslint-disable-next-line @typescript-eslint/triple-slash-reference -- makes the `?raw` typings travel with this module to consumers' type checks
/// <reference path="./glsl.d.ts" />
import type { SlideColor } from '@trip-pack/core';

import baseSource from './base.glsl?raw';
import blurSource from './blur.glsl?raw';
import colorSource from './color.glsl?raw';
import composeSource from './compose.glsl?raw';
import lutSource from './lut.glsl?raw';
import quadSource from './quad.glsl?raw';

const HEADER = '#version 300 es\nprecision highp float;\nprecision highp int;\n';

/** Full-screen triangle vertex shader. */
export const QUAD_VERTEX = HEADER + quadSource;

/** Separable Gaussian blur pass. */
export const BLUR_FRAGMENT = HEADER + blurSource;

/**
 * Which prd 3.20.6 steps a colour needs; each step whose parameters are the identity is left out
 * of the compiled shader (color.glsl `ENHANCE_*` defines).
 */
export type EnhanceSteps = {
  /** WB gains ≠ 1, black ≠ 0 or white ≠ 1. */
  readonly levels: boolean;
  readonly gamma: boolean;
  /** shadows or highlights > 0 (also: the luma base pass runs). */
  readonly localTone: boolean;
  readonly contrast: boolean;
  readonly vibrance: boolean;
};

/** The steps `color` needs (prd 3.20.6; identity parameters → step left out). */
export function enhanceSteps(color: SlideColor): EnhanceSteps {
  return {
    levels: color.wbGain.some((g) => g !== 1) || color.black !== 0 || color.white !== 1,
    gamma: color.gamma !== 1,
    localTone: color.shadows > 0 || color.highlights > 0,
    contrast: color.contrast > 0,
    vibrance: color.vibrance > 0,
  };
}

/** Stable cache key of a step set (one compiled program per key). */
export function enhanceStepsKey(steps: EnhanceSteps): string {
  return [steps.levels, steps.gamma, steps.localTone, steps.contrast, steps.vibrance]
    .map((on) => (on ? '1' : '0'))
    .join('');
}

function enhanceDefines(steps: EnhanceSteps): string {
  const defines: Array<[boolean, string]> = [
    [steps.levels, 'ENHANCE_LEVELS'],
    [steps.gamma, 'ENHANCE_GAMMA'],
    [steps.localTone, 'ENHANCE_LOCAL_TONE'],
    [steps.contrast, 'ENHANCE_CONTRAST'],
    [steps.vibrance, 'ENHANCE_VIBRANCE'],
  ];
  return defines.map(([on, name]) => (on ? `#define ${name}\n` : '')).join('');
}

/** Slide composition: crop/fit + enhance colour (prd 3.20.6) + LUT (prd 3.8). */
export function composeFragment(steps: EnhanceSteps): string {
  return HEADER + enhanceDefines(steps) + colorSource + lutSource + composeSource;
}

/** The steps up to gamma (WB / levels / gamma): all the luma base pass needs. */
export function preToneSteps(steps: EnhanceSteps): EnhanceSteps {
  return { ...steps, localTone: false, contrast: false, vibrance: false };
}

/** Luma base of the local tone step, before its blur (prd 3.20.6); uses only {@link preToneSteps}. */
export function baseFragment(steps: EnhanceSteps): string {
  return HEADER + enhanceDefines(preToneSteps(steps)) + colorSource + baseSource;
}
