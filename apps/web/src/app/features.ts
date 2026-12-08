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
} as const;
