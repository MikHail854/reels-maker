/**
 * Output names (prd 2.4): trip folder, chapter folders `NN_<title>`, slide files `NN.jpg`,
 * file-system-safe sanitizing and ` (2)` collision suffixes.
 */
import type { TripPlan } from '@trip-pack/core';

import {
  MAX_FILE_NAME_LENGTH,
  MAX_TITLE_LENGTH,
  MAX_TRIP_NAME_LENGTH,
  NUMBER_PREFIX_MIN_DIGITS,
  SUMMARY_FOLDER_NUMBER,
  SUMMARY_FOLDER_TITLE,
  TRIP_NAME_PREFIX,
} from './constants';

/** Characters invalid in Windows/macOS/Linux file names, and control characters. */
// eslint-disable-next-line no-control-regex -- control characters are exactly what is removed
const FORBIDDEN_CHARS = /[<>:"/\\|?*\u0000-\u001f\u007f]/g;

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

/**
 * {@link sanitizeName} for a file name: the extension survives truncation
 * (`MAX_FILE_NAME_LENGTH` code points in total).
 */
export function sanitizeFileName(raw: string, maxLength: number = MAX_FILE_NAME_LENGTH): string {
  const { base, ext } = splitExtension(raw.normalize('NFC'));
  const safeExt = ext.replace(FORBIDDEN_CHARS, '_');
  const extLength = Array.from(safeExt).length;
  if (extLength === 0 || base.trim() === '') return sanitizeName(raw, maxLength);
  return sanitizeName(`${truncate(base, maxLength - extLength).trimEnd()}${safeExt}`, maxLength);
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

/** Chapter folder `NN_<title>` (prd 2.4); `number` is 1-based, `width` from {@link numberWidth}. */
export function chapterFolderName(number: number, title: string, width: number): string {
  return `${pad(number, width)}_${sanitizeName(title, MAX_TITLE_LENGTH)}`;
}

/** Folder of the trip summary carousel: `00_Итоги поездки` (prd 2.4). */
export function summaryFolderName(width: number): string {
  return `${pad(SUMMARY_FOLDER_NUMBER, width)}_${SUMMARY_FOLDER_TITLE}`;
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
