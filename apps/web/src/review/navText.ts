/** Texts of the review navigation (prd 3.22.6.2–6.3, 6.9). */
import { t, tPlural } from '../app/i18n/ru';
import type { EntryModel } from './layout';

/** Numbers of the sidebar stats (prd 3.22.6.2). */
export type ReviewStats = {
  /** Photos of the trip («файлов»; videos are not shown in Review, prd 3.22.6.10). */
  readonly files: number;
  /** Distinct photos on the carousels («лучших»). */
  readonly best: number;
  readonly groups: number;
  readonly carousels: number;
};

/** Navigation text of an entry: «Итоги поездки», `День {n} · {places}` or `День {n}`. */
export function entryNavText(entry: EntryModel): string {
  if (entry.kind === 'summary' || !entry.hasPlace) return entry.title;
  return t('review.group.nav', { n: entry.dayIndex, title: entry.title });
}

/** «{files} файлов → {kept} лучших» and «{groups} глав · {carousels} каруселей» (plurals). */
export function statsLines(stats: ReviewStats): readonly [string, string] {
  return [
    t('review.stats.filesBest', {
      files: tPlural('review.stats.files', stats.files),
      best: tPlural('review.stats.best', stats.best),
    }),
    t('review.stats.groupsCarousels', {
      groups: tPlural('review.stats.groups', stats.groups),
      carousels: tPlural('review.stats.carousels', stats.carousels),
    }),
  ];
}
