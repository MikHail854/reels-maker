/**
 * Debug mode (prd 3.14.2): active only with `?debug=1` in the URL. Then the review screen offers a
 * download of the debug report and `window.__tripPackDebug()` returns the same object (for the
 * Playwright eval, prd 3.14.3). Without the flag nothing is exposed or rendered. The report holds
 * file names; it is only created locally by the user's own click and never sent anywhere.
 */
import type { AnalysisStats } from '@trip-pack/analysis-web';
import {
  ANALYSIS_VERSION,
  type DebugCarousel,
  type DebugRow,
  type ErrorCode,
  explainCarousels,
  explainPlan,
  type TripSettings,
} from '@trip-pack/core';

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
  /** Codes of the run warnings. */
  readonly warnings: ReadonlyArray<ErrorCode>;
  readonly rows: ReadonlyArray<DebugRow>;
  /** Carousels of the effective plan in slide order, summary first (prd 3.16.1). */
  readonly carousels: ReadonlyArray<DebugCarousel>;
};

/** Global hook installed in debug mode; `null` until a trip session exists. */
export type DebugHook = () => DebugReport | null;

/** Window slot of the hook. */
export type DebugTarget = { __tripPackDebug?: DebugHook };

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
    warnings: session.warnings.map((w) => w.code),
    rows: explainPlan(planInputOf(session), session.applied.plan),
    carousels: explainCarousels(session.applied.plan),
  };
}

/**
 * Installs `target.__tripPackDebug` only when `search` enables debug mode (prd 3.14.2).
 *
 * @returns whether the hook was installed
 */
export function installDebugHook(
  target: DebugTarget,
  search: string,
  currentSession: () => TripSession | null,
): boolean {
  if (!isDebugMode(search)) return false;
  target.__tripPackDebug = () => {
    const session = currentSession();
    return session === null ? null : debugReport(session);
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
