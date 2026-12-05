// eslint-disable-next-line @typescript-eslint/triple-slash-reference -- makes the `?raw` typings travel with this module to consumers' type checks
/// <reference path="./glsl.d.ts" />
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

/** Slide composition: crop/fit + colour normalization + LUT (prd 3.8). */
export const COMPOSE_FRAGMENT = HEADER + colorSource + lutSource + composeSource;
