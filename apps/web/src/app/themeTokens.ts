/**
 * Colour tokens of the visual system (prd 3.22.1, variant A), copied from the design boards.
 * `index.css` declares the same values as CSS variables `--tp-<kebab-name>` (light on `:root`,
 * dark in the media-query and `data-theme="dark"` blocks); `themeTokens.test.ts` checks that the
 * stylesheet and this module agree and that the text/background pairs meet WCAG AA.
 */

/** Token names (camelCase here, `--tp-kebab-case` in CSS). */
export type ColorToken =
  | 'bg'
  | 'text'
  | 'line'
  | 'soft'
  | 'muted'
  | 'sel'
  | 'btnBg'
  | 'btnLine'
  | 'dash'
  | 'panel'
  | 'note'
  | 'seg'
  | 'segDialog'
  | 'segOn'
  | 'navFg'
  | 'btnFg'
  | 'primaryBg'
  | 'primaryFg';

/** One theme: `#rrggbb` per token. */
export type ThemeTokens = Readonly<Record<ColorToken, string>>;

// prd 3.22.1: light board.
export const LIGHT_TOKENS: ThemeTokens = {
  bg: '#fafaf9',
  text: '#1c1c1a',
  line: '#ebeae6',
  soft: '#62615d',
  // Board value #77766f is 4.37:1 on bg (fails the AA 4.5:1 rule of prd 3.22.1); darkened by the
  // smallest step that passes (4.56:1 on bg, 4.76:1 on panel).
  muted: '#74736c',
  sel: '#efeeea',
  btnBg: '#ffffff',
  btnLine: '#e2e1dc',
  dash: '#d4d3ce',
  panel: '#ffffff',
  note: '#f4f3f0',
  seg: '#efeeea',
  // prd 3.22.1 gives the dialog track only for dark; light dialogs keep the regular track.
  segDialog: '#efeeea',
  segOn: '#ffffff',
  navFg: '#3d3c39',
  btnFg: '#3d3c39',
  primaryBg: '#1c1c1a',
  primaryFg: '#ffffff',
};

// prd 3.22.1: dark board.
export const DARK_TOKENS: ThemeTokens = {
  bg: '#141413',
  text: '#ecebe8',
  line: '#262624',
  soft: '#a9a7a1',
  muted: '#8f8d88',
  sel: '#242422',
  btnBg: '#1c1c1b',
  btnLine: '#2f2f2d',
  dash: '#3a3a37',
  panel: '#1c1c1b',
  note: '#242422',
  seg: '#1f1f1d',
  segDialog: '#141413',
  segOn: '#2e2e2b',
  navFg: '#c9c7c1',
  btnFg: '#d6d4ce',
  primaryBg: '#ecebe8',
  primaryFg: '#141413',
};

/** CSS custom property of a token: `btnLine` → `--tp-btn-line`. */
export function cssVarName(token: ColorToken): string {
  return `--tp-${token.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
}
