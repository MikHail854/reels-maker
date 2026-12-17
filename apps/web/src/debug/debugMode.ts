/**
 * Debug mode (prd 3.14.2): active only with `?debug=1` in the URL. Then the review screen offers a
 * download of the debug report and `window.__tripPackDebug()` returns the same object (for the
 * Playwright eval, prd 3.14.3). Without the flag nothing is exposed or rendered. The report holds
 * file names; it is only created locally by the user's own click and never sent anywhere.
 */
import type { AnalysisStats } from '@trip-pack/analysis-web';
import {
  ANALYSIS_VERSION,
  type CaptionContext,
  captionCandidateTiers,
  type CaptionScene,
  type CaptionStyleViolation,
  captionStyleViolations,
  type CarouselSceneDetail,
  carouselSceneDetail,
  type DebugCarousel,
  type DebugRow,
  type ErrorCode,
  explainCarousels,
  explainPlan,
  type PlanCaption,
  planCaptionVariant,
  planCarousel,
  type SceneModel,
  type TripPlan,
  type TripSettings,
  wallHour,
} from '@trip-pack/core';

import { type CaptionAssets, loadCaptionAssets, tripCaptions } from '../pipeline/captions';
import { planInputOf, type TripSession } from '../pipeline/session';

/**
 * Report format version (prd 3.14.2). v2 (prd 3.16.1): rows carry `capturedAt` and `embedding`,
 * the report lists `carousels`.
 */
export const DEBUG_REPORT_VERSION = 2;

/** Download file name (prd 3.14.2). */
export const DEBUG_REPORT_FILE = 'trip-pack-debug.json';

/** Debug report (prd 3.14.2); JSON-safe (no bigint, typed arrays or functions). */
export type DebugReport = {
  readonly version: typeof DEBUG_REPORT_VERSION;
  readonly appAnalysisVersion: number;
  readonly settings: TripSettings;
  readonly stats: AnalysisStats;
  readonly timings?: TripSession['timings'];
  /** Codes of the run warnings. */
  readonly warnings: ReadonlyArray<ErrorCode>;
  readonly rows: ReadonlyArray<DebugRow>;
  /** Carousels of the effective plan in slide order, summary first (prd 3.16.1). */
  readonly carousels: ReadonlyArray<DebugCarousel>;
};

/** Global hook installed in debug mode; `null` until a trip session exists. */
export type DebugHook = () => DebugReport | null;

/** Caption variants dumped per carousel (variant 0 = the shown caption, prd 3.22.8.5). */
export const DEBUG_CAPTION_VARIANTS = 3;

/**
 * Scene diagnostics of a carousel: the raw zero-shot winner before the prd 3.22.8.4 thresholds
 * (`carouselSceneDetail`; the dump rounds it in `sceneDetailOf`).
 */
export type DebugSceneDetail = CarouselSceneDetail;

/** One generated caption variant (prd 3.22.8.5). */
export type DebugCaptionVariant = {
  readonly variant: number;
  readonly text: string;
  /** Phrase-bank template id; `null` = fallback caption. */
  readonly templateId: string | null;
  /** Broken style rules (prd 3.22.8.2) — expected empty; length unchecked for the fallback. */
  readonly violations: ReadonlyArray<CaptionStyleViolation>;
};

/** Caption dump of one carousel (eval of prd 3.22.8, T59). Holds place names: private output. */
export type DebugCaption = {
  /** Carousel key: `"summary"` or the chapter id. */
  readonly key: string;
  readonly kind: CaptionContext['kind'];
  /** Scene used for generation (prd 3.22.8.4). */
  readonly scene: CaptionScene;
  /** Raw zero-shot winner; `null` without a scene model or slide embeddings. */
  readonly sceneDetail: DebugSceneDetail | null;
  readonly place: string | null;
  /** People condition (prd 3.22.8.2) and the number of slides with ≥ 1 face. */
  readonly people: boolean;
  readonly faceSlides: number;
  /** Local wall hour of the cover (0–23). */
  readonly coverHour: number;
  readonly tripDays: number;
  /** Valid candidates per tier (prd 3.22.8.5), top tier first. */
  readonly tierSizes: ReadonlyArray<number>;
  /** Index of the plan default in the candidate cycle (prd 3.22.8.7.2); 0 = no earlier repeat. */
  readonly defaultIndex: number;
  /** Variants 0.. from the plan default (variant 0 = the shown generated caption). */
  readonly variants: ReadonlyArray<DebugCaptionVariant>;
};

/** Async hook of the caption dump; `null` until a trip session exists. */
export type DebugCaptionsHook = () => Promise<ReadonlyArray<DebugCaption> | null>;

/** Window slots of the hooks. */
export type DebugTarget = {
  __tripPackDebug?: DebugHook;
  __tripPackCaptions?: DebugCaptionsHook;
};

/** True when the query string (`location.search`) has `debug=1` (prd 3.14.2). */
export function isDebugMode(search: string): boolean {
  return new URLSearchParams(search).get('debug') === '1';
}

/** Debug mode of this page; false outside a browser. */
export const DEBUG_MODE = typeof window !== 'undefined' && isDebugMode(window.location.search);

/**
 * Builds the report of a session (prd 3.14.2). Rows explain `session.applied.plan` — the effective
 * plan the review screen shows (carousel edits from overrides included) — against the same
 * `buildPlan` input the session plan was built from.
 */
export function debugReport(session: TripSession): DebugReport {
  return {
    version: DEBUG_REPORT_VERSION,
    appAnalysisVersion: ANALYSIS_VERSION,
    settings: session.settings,
    stats: session.stats,
    ...(session.timings ? { timings: session.timings } : {}),
    warnings: session.warnings.map((w) => w.code),
    rows: explainPlan(planInputOf(session), session.applied.plan),
    carousels: explainCarousels(session.applied.plan),
  };
}

const round3 = (v: number): number => Math.round(v * 1000) / 1000;

/** {@link carouselSceneDetail} of a carousel's slides, mean and share rounded to 3 decimals (prd 3.22.8.4). */
function sceneDetailOf(
  slideItems: ReadonlyArray<TripSession['items'][number] | undefined>,
  model: SceneModel | null,
): DebugSceneDetail | null {
  const detail = carouselSceneDetail(
    slideItems.map((i) => i?.features?.embedding ?? null),
    model,
  );
  return detail === null
    ? null
    : { ...detail, mean: round3(detail.mean), argmaxShare: round3(detail.argmaxShare) };
}

/** Caption dump of one plan caption; `null` when its key has no carousel. */
function debugCaption(
  plan: TripPlan,
  items: ReadonlyMap<string, TripSession['items'][number]>,
  caption: PlanCaption,
  assets: CaptionAssets,
): DebugCaption | null {
  const carousel = planCarousel(plan, caption.key);
  if (carousel === null) return null;
  const ctx = caption.context;
  const slideItems = carousel.slides.map((s) => items.get(s.itemId));
  const variants = Array.from({ length: DEBUG_CAPTION_VARIANTS }, (_, variant) => {
    const { text, templateId } = planCaptionVariant(caption, variant);
    const checkLength = templateId !== null;
    return {
      variant,
      text,
      templateId,
      violations: captionStyleViolations(text, { people: ctx.people, checkLength }),
    };
  });
  return {
    key: caption.key,
    kind: ctx.kind,
    scene: ctx.scene,
    sceneDetail: sceneDetailOf(slideItems, assets.sceneModel),
    place: ctx.place,
    people: ctx.people,
    faceSlides: slideItems.filter((i) => (i?.features?.faces?.count ?? 0) >= 1).length,
    coverHour: wallHour(ctx.coverWallMs),
    tripDays: ctx.tripDays,
    tierSizes: captionCandidateTiers(ctx, assets.bank).map((t) => t.length),
    defaultIndex: caption.defaultIndex,
    variants,
  };
}

/**
 * Caption dump of the effective plan (eval of prd 3.22.8, T59/T67) via `tripCaptions`: per
 * carousel in publication order (summary first, prd 3.22.6.6) the scene, place, people flag and
 * {@link DEBUG_CAPTION_VARIANTS} generated variants starting at the plan default (variant 0 = the
 * shown caption, no repeated default within the plan, prd 3.22.8.7.2). User-edited texts and
 * variants are ignored: the dump shows the generated captions.
 */
export function debugCaptions(
  session: TripSession,
  assets: CaptionAssets,
): ReadonlyArray<DebugCaption> {
  const plan = session.applied.plan;
  const items = new Map(session.items.map((i) => [i.id, i]));
  const { entries } = tripCaptions(
    { plan, overrides: session.overrides, items, offsetResolver: session.offsetResolver },
    assets,
  );
  return entries.flatMap((caption) => {
    const dumped = debugCaption(plan, items, caption, assets);
    return dumped === null ? [] : [dumped];
  });
}

/**
 * Installs `target.__tripPackDebug` and `target.__tripPackCaptions` only when `search` enables
 * debug mode (prd 3.14.2). The caption hook loads the caption assets on first call.
 *
 * @returns whether the hooks were installed
 */
export function installDebugHook(
  target: DebugTarget,
  search: string,
  currentSession: () => TripSession | null,
  loadAssets: () => Promise<CaptionAssets> = loadCaptionAssets,
): boolean {
  if (!isDebugMode(search)) return false;
  target.__tripPackDebug = () => {
    const session = currentSession();
    return session === null ? null : debugReport(session);
  };
  target.__tripPackCaptions = async () => {
    const session = currentSession();
    if (session === null) return null;
    return debugCaptions(session, await loadAssets());
  };
  return true;
}

/** Downloads the report as {@link DEBUG_REPORT_FILE} (Blob + object URL, revoked after). */
export function downloadDebugReport(report: DebugReport): void {
  const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  try {
    const link = document.createElement('a');
    link.href = url;
    link.download = DEBUG_REPORT_FILE;
    link.click();
  } finally {
    // The click starts the download synchronously; revoke on the next task to be safe.
    setTimeout(() => {
      URL.revokeObjectURL(url);
    }, 0);
  }
}
