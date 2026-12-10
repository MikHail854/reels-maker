/**
 * Where a save goes, by capability (prd 3.24.2) — feature detection only, never the user agent
 * (planning MVP-1.8):
 * - one carousel: a coarse pointer **and** Web Share with files → share (two steps); otherwise
 *   always a ZIP handed to the browser download (prd 3.24.2.1);
 * - all carousels: chosen by the clicked button — «Скачать архив» (ZIP) everywhere, «Сохранить в
 *   папку…» only where `showDirectoryPicker` exists (prd 3.24.2.3).
 */
import { SLIDE_MIME_TYPE, supportsDirectoryExport } from '@trip-pack/export-web';

/** What the browser can do for a save. */
export type SaveCapabilities = {
  /** `matchMedia("(pointer: coarse)")` matches (touch device). */
  readonly coarsePointer: boolean;
  /** `navigator.canShare({ files })` accepts JPEG slide files. */
  readonly shareFiles: boolean;
  /** `showDirectoryPicker` exists (desktop Chromium): «Сохранить в папку…» is offered. */
  readonly directory: boolean;
};

/** Target of a per-carousel «Сохранить» (prd 3.24.2.4). */
export type CarouselSaveTarget = 'share' | 'zip';

/** Target of «Сохранить все»: the clicked button (prd 3.24.2.3–3.24.2.4). */
export type SaveAllTarget = 'directory' | 'zip';

/**
 * Per-carousel target (prd 3.24.2.1): share on touch devices that share files, else always a ZIP
 * download (the folder picker is not used for one carousel).
 */
export function carouselSaveTarget(caps: SaveCapabilities): CarouselSaveTarget {
  return caps.coarsePointer && caps.shareFiles ? 'share' : 'zip';
}

/** The slice of `navigator` used for sharing files. */
export type ShareNavigator = {
  readonly canShare?: (data: ShareData) => boolean;
  readonly share?: (data: ShareData) => Promise<void>;
};

/** The slice of the browser globals read by {@link readSaveCapabilities}. */
export type SaveEnvironment = {
  readonly matchMedia?: (query: string) => { readonly matches: boolean };
  readonly navigator?: ShareNavigator;
};

/** Whether `nav` can share `files` (`navigator.canShare({ files })`); false without the API. */
export function canShareFiles(
  nav: ShareNavigator | undefined,
  files: ReadonlyArray<File>,
): boolean {
  if (typeof nav?.canShare !== 'function') return false;
  try {
    return nav.canShare({ files: [...files] });
  } catch {
    return false; // e.g. a browser that throws on unknown members
  }
}

/** A tiny JPEG-typed file to ask `canShare` before any slide is rendered. */
function probeFile(): File {
  return new File([new Uint8Array(0)], '01.jpg', { type: SLIDE_MIME_TYPE });
}

/** Reads the save capabilities of the browser (feature detection, prd 3.22.7.1). */
export function readSaveCapabilities(env: SaveEnvironment = globalThis): SaveCapabilities {
  const coarsePointer = env.matchMedia?.('(pointer: coarse)').matches ?? false;
  return {
    coarsePointer,
    // Only probed where it matters (touch), so desktop never builds a probe file.
    shareFiles: coarsePointer && canShareFiles(env.navigator, [probeFile()]),
    directory: supportsDirectoryExport(),
  };
}
