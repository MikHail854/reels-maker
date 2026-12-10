/**
 * Where a save goes, by capability (prd 3.22.7.1–3.22.7.2) — feature detection only, never the
 * user agent (planning MVP-1.8):
 * - one carousel: a coarse pointer **and** Web Share with files → share (two steps); else a picked
 *   folder when `showDirectoryPicker` exists; else a ZIP download;
 * - all carousels: a picked folder when `showDirectoryPicker` exists, else ZIP (parts).
 */
import { SLIDE_MIME_TYPE, supportsDirectoryExport } from '@trip-pack/export-web';

/** What the browser can do for a save. */
export type SaveCapabilities = {
  /** `matchMedia("(pointer: coarse)")` matches (touch device). */
  readonly coarsePointer: boolean;
  /** `navigator.canShare({ files })` accepts JPEG slide files. */
  readonly shareFiles: boolean;
  /** `showDirectoryPicker` exists (desktop Chromium). */
  readonly directory: boolean;
};

/** Target of a per-carousel «Сохранить» (prd 3.22.7.1). */
export type CarouselSaveTarget = 'share' | 'directory' | 'zip';

/** Target of «Сохранить все» (prd 3.22.7.2). */
export type SaveAllTarget = 'directory' | 'zip';

/** Per-carousel target (prd 3.22.7.1): share on touch devices that share files, else folder, else ZIP. */
export function carouselSaveTarget(caps: SaveCapabilities): CarouselSaveTarget {
  if (caps.coarsePointer && caps.shareFiles) return 'share';
  return caps.directory ? 'directory' : 'zip';
}

/** Save-all target (prd 3.22.7.2): a folder when it can be picked, else ZIP (also on mobile). */
export function saveAllTarget(caps: Pick<SaveCapabilities, 'directory'>): SaveAllTarget {
  return caps.directory ? 'directory' : 'zip';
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
