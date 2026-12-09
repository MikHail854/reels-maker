import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  type ColorToken,
  cssVarName,
  DARK_TOKENS,
  LIGHT_TOKENS,
  type ThemeTokens,
} from './themeTokens';

const CSS = readFileSync(new URL('../index.css', import.meta.url), 'utf8');

/** WCAG 2.x relative luminance of `#rrggbb`. */
function luminance(hex: string): number {
  const channels = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const [r = 0, g = 0, b = 0] = channels.map((c) =>
    c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4,
  );
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG 2.x contrast ratio (1..21). */
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** `--tp-*` declarations of the first block that follows `selector` in index.css. */
function cssBlockVars(selector: string, from = 0): Record<string, string> {
  const at = CSS.indexOf(`${selector} {`, from);
  if (at < 0) throw new Error(`selector not found: ${selector}`);
  const body = CSS.slice(at, CSS.indexOf('}', at));
  const vars: Record<string, string> = {};
  for (const m of body.matchAll(/(--tp-[\w-]+):\s*(#[0-9a-f]{6});/gi)) {
    vars[m[1] ?? ''] = (m[2] ?? '').toLowerCase();
  }
  return vars;
}

function asCssVars(tokens: ThemeTokens): Record<string, string> {
  return Object.fromEntries(
    (Object.keys(tokens) as ColorToken[]).map((k) => [cssVarName(k), tokens[k]]),
  );
}

// [foreground, background, minimum ratio]
const AA_PAIRS: ReadonlyArray<readonly [ColorToken, ColorToken, number]> = [
  ['text', 'bg', 4.5],
  ['soft', 'bg', 4.5],
  ['muted', 'bg', 4.5],
  ['text', 'panel', 4.5],
  ['soft', 'panel', 4.5],
  ['muted', 'panel', 4.5],
  ['text', 'note', 4.5],
  ['soft', 'note', 4.5],
  ['text', 'sel', 4.5],
  ['primaryFg', 'primaryBg', 4.5],
  ['btnFg', 'btnBg', 4.5],
  ['navFg', 'bg', 4.5],
  ['text', 'segOn', 4.5],
  ['soft', 'seg', 4.5],
];

describe('theme tokens', () => {
  it('match the light :root block of index.css when compared', () => {
    // prd 3.22.1
    expect(cssBlockVars(':root')).toEqual(asCssVars(LIGHT_TOKENS));
  });

  it('match the media-query dark block of index.css when the OS prefers dark', () => {
    // prd 3.22.2
    const media = CSS.indexOf('@media (prefers-color-scheme: dark)');

    expect(cssBlockVars(":root:not([data-theme='light'])", media)).toEqual(asCssVars(DARK_TOKENS));
  });

  it('match the forced dark block of index.css when data-theme is dark', () => {
    // prd 3.22.2
    expect(cssBlockVars(":root[data-theme='dark']")).toEqual(asCssVars(DARK_TOKENS));
  });

  it.each([
    ['light', LIGHT_TOKENS],
    ['dark', DARK_TOKENS],
  ] as const)('meet WCAG AA for text/background pairs in the %s theme', (_name, tokens) => {
    // prd 3.22.1: 4.5:1 for body text
    const failing = AA_PAIRS.filter(([fg, bg, min]) => contrast(tokens[fg], tokens[bg]) < min).map(
      ([fg, bg]) => `${fg}/${bg} ${contrast(tokens[fg], tokens[bg]).toFixed(2)}`,
    );

    expect(failing).toEqual([]);
  });

  it('computes 21:1 for black on white when checked against the WCAG reference', () => {
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 5);
  });
});

describe('cssVarName', () => {
  it('converts camelCase token names to --tp- kebab case when called', () => {
    expect(cssVarName('btnLine')).toBe('--tp-btn-line');
  });
});
