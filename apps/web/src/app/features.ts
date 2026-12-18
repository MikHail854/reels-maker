/**
 * Feature flags of parked work. A flag set to `false` hides the feature in the UI and keeps its
 * effect out of the plan, so the code stays built and tested and can be switched back on.
 */
export const FEATURES = {
  /**
   * Auto-enhance and one style per carousel (prd 3.20, MVP-1.7). Parked 2026-12-09: the owner
   * rejected one global rule (T52 eval); resume notes in `.claude/tasks/tasks.md` Task 52.
   * Off → every slide is rendered with the identity color, enhance UI hidden, stored enhance
   * overrides kept but ignored.
   */
  autoEnhance: false,
  /**
   * Video files: picking, ingest, posters, clips in carousels (prd 3.1.2, 3.2.3). Parked
   * 2026-12-18: the first release is photo-only. Off → the picker offers images only, ingest skips
   * videos as files of another type, no video reaches analysis, carousels or export.
   */
  video: false,
  /**
   * The «Рилсы» review section (MVP-2 reels). Parked 2026-12-18: the first release has no reels.
   * Off → the section is hidden and a stored `reels` selection falls back to all carousels.
   */
  reels: false,
} as const;
