/**
 * Output names (prd 2.4, prd 3.22.7.3): trip folder, carousel folders `<NN title>`, slide files
 * `NN.jpg`, file-system-safe sanitizing and ` (2)` collision suffixes.
 */
import type { TripPlan } from '@trip-pack/core';

import {
  MAX_TITLE_LENGTH,
  MAX_TRIP_NAME_LENGTH,
  NUMBER_PREFIX_MIN_DIGITS,
  TRIP_NAME_PREFIX,
} from './constants';

/**
 * Characters invalid in Windows/macOS/Linux file names, control characters, and bidi controls
 * (they can make `gpj.exe` read as `exe.jpg`, prd 3.26.5).
 */
const FORBIDDEN_CHARS =
  // eslint-disable-next-line no-control-regex -- control characters are exactly what is removed
  /[<>:"/\\|?*\u0000-\u001f\u007f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/** Windows reserved device names, also with an extension (`CON.txt`). */
const RESERVED_NAME = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i;

/** Longest extension kept apart from the base name when truncating (`.jpeg`, `.heic`, …). */
const MAX_EXTENSION_LENGTH = 10;

/** Replacement of an empty name. */
const EMPTY_NAME = '_';

function truncate(text: string, maxLength: number): string {
  const codePoints = Array.from(text); // never split a surrogate pair
  return codePoints.length <= maxLength ? text : codePoints.slice(0, maxLength).join('');
}

/**
 * Makes `raw` a portable file/folder name: Unicode NFC, whitespace runs → one space, forbidden and
 * control characters → `_`, leading dots → `_` (hidden files; ingest skips them), trailing
 * dots/spaces removed (Windows), at most `maxLength` code points, Windows reserved names prefixed
 * with `_`, empty → `_`. Cyrillic and other letters are kept.
 */
export function sanitizeName(raw: string, maxLength: number = MAX_TITLE_LENGTH): string {
  const cleaned = raw
    .normalize('NFC')
    .replace(/\s+/g, ' ') // tabs/newlines become spaces before control characters are replaced
    .replace(FORBIDDEN_CHARS, '_')
    .trim()
    .replace(/^\.+/, '_');
  const name = truncate(cleaned, maxLength).replace(/[. ]+$/, '');
  if (name === '') return EMPTY_NAME;
  return RESERVED_NAME.test(name) ? `_${name}` : name;
}

/** Splits `name` into base and extension (with the dot); no extension → `''`. */
export function splitExtension(name: string): { readonly base: string; readonly ext: string } {
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || name.length - dot > MAX_EXTENSION_LENGTH) return { base: name, ext: '' };
  return { base: name.slice(0, dot), ext: name.slice(dot) };
}

/** Whether a name is a file (suffix goes before the extension) or a folder. */
export type NameKind = 'file' | 'folder';

/** `name` with the collision suffix ` (n)`: `IMG_1.jpg` → `IMG_1 (2).jpg`, `Trip` → `Trip (2)`. */
export function withSuffix(name: string, n: number, kind: NameKind): string {
  if (kind === 'folder') return `${name} (${n})`;
  const { base, ext } = splitExtension(name);
  return `${base} (${n})${ext}`;
}

/** Collision key: file systems of Windows/macOS compare names case-insensitively. */
export function nameKey(name: string): string {
  return name.normalize('NFC').toLowerCase();
}

/**
 * Returns `name`, or the first ` (2)`, ` (3)`… variant whose {@link nameKey} is not in `taken`
 * (prd 2.4, prd 3.12.6), and adds the chosen key to `taken`.
 */
export function uniqueName(name: string, taken: Set<string>, kind: NameKind): string {
  let candidate = name;
  for (let n = 2; taken.has(nameKey(candidate)); n++) candidate = withSuffix(name, n, kind);
  taken.add(nameKey(candidate));
  return candidate;
}

/** Digits of the `NN` prefixes for `count` numbered entries: at least 2, so they sort. */
export function numberWidth(count: number): number {
  return Math.max(NUMBER_PREFIX_MIN_DIGITS, String(Math.max(0, count)).length);
}

function pad(n: number, width: number): string {
  return String(n).padStart(width, '0');
}

/**
 * Carousel folder `<NN title>` (prd 3.22.7.3): the publication number as given by core
 * `publicationOrder` (already zero-padded, summary `00`), a space and the sanitized full title.
 */
export function carouselFolderName(number: string, title: string): string {
  return `${number} ${sanitizeName(title, MAX_TITLE_LENGTH)}`;
}

/** Slide file `NN.jpg` (prd 2.4): `index` is 0-based, so the cover is `01.jpg`. */
export function slideFileName(index: number, slideCount: number): string {
  return `${pad(index + 1, numberWidth(slideCount))}.jpg`;
}

/** `YYYY-MM-DD` of an epoch-ms instant in the browser's time zone. */
export function formatLocalDate(epochMs: number): string {
  const d = new Date(epochMs);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1, 2)}-${pad(d.getDate(), 2)}`;
}

/**
 * Default trip name `Trip_<dateFrom>_<dateTo>` (YYYY-MM-DD, prd 2.4) from the first chapter start
 * and the latest chapter end, in the browser's time zone; `Trip` for a plan without chapters.
 * The user may edit it; pass the result through {@link sanitizeTripName}.
 */
export function defaultTripName(plan: TripPlan, formatDate = formatLocalDate): string {
  const first = plan.chapters[0];
  if (first === undefined) return TRIP_NAME_PREFIX;
  const to = Math.max(...plan.chapters.map((c) => c.dateTo));
  return `${TRIP_NAME_PREFIX}_${formatDate(first.dateFrom)}_${formatDate(to)}`;
}

/** File-system-safe trip folder name (user-edited or default). */
export function sanitizeTripName(name: string): string {
  return sanitizeName(name, MAX_TRIP_NAME_LENGTH);
}
