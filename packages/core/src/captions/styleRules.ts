/**
 * Caption style rules (prd 3.22.8.2). Pure, no `Intl`: emoji are counted with Unicode property
 * regexes (core runs on engines without `Intl.Segmenter`).
 */
import {
  CAPTION_EMOJI_MAX,
  CAPTION_EMOJI_MIN,
  CAPTION_EXCLAMATIONS_MAX,
  CAPTION_MAX_CHARS,
  CAPTION_MIN_CHARS,
} from '../constants';

/** Banned words/stems, matched case-insensitively as substrings (prd 3.22.8.2). */
export const CAPTION_BANNED_STEMS: ReadonlyArray<string> = [
  'незабываем',
  'волшебн',
  'атмосферн',
  'окунул',
  'невероятн',
  'потрясающ',
  'райск',
  'сказочн',
  'лучшие моменты',
  'эмоци',
  'впечатлени',
  'делюсь',
  'подписыва',
  'лайк',
  'пишите в комментари',
];

/** A broken style rule (prd 3.22.8.2). */
export type CaptionStyleViolation =
  'length' | 'emoji' | 'exclamation' | 'question' | 'hashtag' | 'banned' | 'we';

/** Variation selector 16 and zero-width joiner, kept as escapes so the pattern stays readable. */
const VS16 = '\\u{FE0F}';
const ZWJ = '\\u{200D}';
const SKIN_TONE = '[\\u{1F3FB}-\\u{1F3FF}]';

/**
 * Base of one emoji: a regional-indicator pair (a flag); a code point shown as emoji by default
 * (`Emoji_Presentation`, e.g. 🌊); a reserved pictographic code point (future emoji); or a
 * text-default pictographic (©, ®, ™, ‼, ☀) only when VS16 asks for the emoji form — so «©» or
 * «™» in plain text is not an emoji.
 */
const EMOJI_BASE =
  '\\p{Regional_Indicator}{2}' +
  '|\\p{Emoji_Presentation}' +
  '|(?!\\p{Emoji})\\p{Extended_Pictographic}' +
  `|\\p{Extended_Pictographic}${VS16}`;

/**
 * One emoji: a base with its variation selectors, skin-tone modifiers and ZWJ-joined parts (a
 * family or a beach with VS16 count once).
 */
const EMOJI_PATTERN = new RegExp(
  `(?:${EMOJI_BASE})(?:${VS16}|${SKIN_TONE}|${ZWJ}\\p{Extended_Pictographic})*`,
  'gu',
);

/** «мы» and its forms as whole words: the first-person plural needs a people carousel. */
const WE_PATTERN = /(?<!\p{L})(мы|нас|нам|нами)(?!\p{L})/iu;

/** Number of emoji in a text, a ZWJ sequence or a flag counting as one (prd 3.22.8.2). */
export function countEmoji(text: string): number {
  return [...text.matchAll(EMOJI_PATTERN)].length;
}

/** Length in Unicode code points (an emoji may count as 1–2+ code points). */
export function captionLength(text: string): number {
  return [...text].length;
}

/** Options of {@link captionStyleViolations}. */
export type CaptionStyleOptions = {
  /** The carousel has a people slide (faces ≥ 1 on ≥ 2 slides): «мы» is allowed. */
  readonly people: boolean;
  /** Check the 40–140 length rule; off only for the fallback caption (prd 3.22.8.5). */
  readonly checkLength?: boolean;
};

/**
 * Style rules a caption breaks (prd 3.22.8.2), empty when valid: 40–140 code points; 1 or 2
 * emoji; at most one «!»; no «?»; no «#»; no banned word/stem (case-insensitive); no «мы» (and its
 * forms нас/нам/нами) unless `people`.
 */
export function captionStyleViolations(
  text: string,
  options: CaptionStyleOptions,
): ReadonlyArray<CaptionStyleViolation> {
  const out: CaptionStyleViolation[] = [];
  const length = captionLength(text);
  if (options.checkLength !== false && (length < CAPTION_MIN_CHARS || length > CAPTION_MAX_CHARS)) {
    out.push('length');
  }
  const emoji = countEmoji(text);
  if (emoji < CAPTION_EMOJI_MIN || emoji > CAPTION_EMOJI_MAX) out.push('emoji');
  if (text.split('!').length - 1 > CAPTION_EXCLAMATIONS_MAX) out.push('exclamation');
  if (text.includes('?')) out.push('question');
  if (text.includes('#')) out.push('hashtag');
  const lower = text.toLowerCase();
  if (CAPTION_BANNED_STEMS.some((stem) => lower.includes(stem))) out.push('banned');
  if (!options.people && WE_PATTERN.test(text)) out.push('we');
  return out;
}

/** True when a caption breaks none of the prd 3.22.8.2 style rules. */
export function isCaptionStyleValid(text: string, options: CaptionStyleOptions): boolean {
  return captionStyleViolations(text, options).length === 0;
}
