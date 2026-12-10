import {
  type ChapterStartWall,
  chapterStartWallResolver,
  type MediaItem,
  type OffsetResolver,
} from '@trip-pack/core';
import { useMemo, useState } from 'react';

import { useApp } from '../app/store';
import { defaultTripName, effectiveTripName } from './tripName';

const NO_ITEMS: ReadonlyArray<MediaItem> = [];
const UTC: OffsetResolver = () => 0;

/**
 * Local wall time of each chapter start (core `chapterStartWallResolver`), built once per item set
 * from the same items and fallback offset the session passes to `buildPlan` (`planInputOf`).
 */
export function useStartWall(): ChapterStartWall {
  const items = useApp((s) => s.session?.items ?? NO_ITEMS);
  const offsetResolver = useApp((s) => s.session?.offsetResolver ?? UTC);
  return useMemo(
    () => chapterStartWallResolver(new Map(items.map((i) => [i.id, i])), offsetResolver),
    [items, offsetResolver],
  );
}

/**
 * Default trip name (prd 3.22.7.4) of the current plan; the current year is read once, when the
 * component mounts (the review opens). Empty without a plan.
 */
export function useDefaultTripName(): string {
  const chapters = useApp((s) => s.plan?.chapters);
  const startWall = useStartWall();
  const [year] = useState(() => new Date().getFullYear());
  return useMemo(
    () => (chapters === undefined ? '' : defaultTripName(chapters, startWall, year)),
    [chapters, startWall, year],
  );
}

/**
 * Trip name shown in the review (prd 3.22.7.4): the name the user typed in the save-all dialog
 * (kept in the overrides), else the default name. Empty without a plan.
 */
export function useTripName(): string {
  const overrides = useApp((s) => s.overrides);
  const defaultName = useDefaultTripName();
  return effectiveTripName(overrides, defaultName);
}
