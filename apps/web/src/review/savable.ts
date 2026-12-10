import { SUMMARY_KEY } from '@trip-pack/core';

import type { AppState } from '../app/store';

/**
 * Whether the applied plan has a carousel to save (prd 3.22.7.2): a summary or a chapter carousel
 * that the user did not exclude from saving (prd 3.22.6.8).
 */
export function hasSavableCarousels(applied: AppState['applied']): boolean {
  if (applied === null) return false;
  const { plan, skipCarousels } = applied;
  // Compare by key: `skipCarousels` may hold stale chapter ids whose carousel is gone.
  const skip = new Set(skipCarousels);
  if (plan.summary !== null && !skip.has(SUMMARY_KEY)) return true;
  return plan.chapters.some((c) => c.carousel !== null && !skip.has(c.id));
}
