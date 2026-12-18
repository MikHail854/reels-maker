import { useState } from 'react';
import type { ReactNode } from 'react';

import { FEATURES } from '../app/features';
import { t } from '../app/i18n/ru';
import { FOCUS_RING } from '../components/ui/styles';
import type { GroupNavProps } from './GroupChips';
import { SECTION_ALL, SECTION_REELS } from './layout';
import { entryNavText, type ReviewStats, statsLines } from './navText';
import { TripSettingsButton } from './TripSettingsButton';

type SidebarProps = GroupNavProps & {
  readonly tripName: string;
  readonly stats: ReviewStats;
  /** Secondary links at the bottom (restart, about, debug report). */
  readonly footer?: ReactNode;
};

/**
 * Desktop sidebar of the review (prd 3.22.6.2): trip name, stats, «Настройки поездки», then the
 * entries («Итоги поездки» first when present, then the day groups) with their carousel counts;
 * the selected one highlighted (`sel`). 260 px wide, shown from 1024 px.
 */
export function Sidebar({ tripName, stats, entries, selectedKey, onSelect, footer }: SidebarProps) {
  const [closed, toggle] = useState<string[]>([]);
  const [filesLine, groupsLine] = statsLines(stats);
  return (
    <div className="flex min-h-full flex-col gap-5" data-testid="review-sidebar">
      <div className="flex flex-col gap-1.5">
        <p className="text-xl font-semibold tracking-[-0.01em]" data-testid="trip-name">
          {tripName}
        </p>
        <p className="text-[13px] text-soft" data-testid="review-stats">
          {filesLine}
          <br />
          {groupsLine}
        </p>
      </div>
      <TripSettingsButton className="-ml-3 self-start" />
      <ReviewSections selected={selectedKey} select={onSelect} />{' '}
      <nav aria-label={t('review.groups')}>
        <ul className="flex flex-col gap-0.5">
          {entries.map((entry) => {
            const id = entry.tripKey;
            const hidden = id && closed.includes(id);
            if (hidden && !entry.tripHeading) return null;
            const on = entry.key === selectedKey;
            return (
              <li key={entry.key}>
                {entry.tripHeading && (
                  <button
                    type="button"
                    className="mt-4 mb-1 flex w-full items-center justify-between border-t border-line px-2 py-3 text-left text-sm font-semibold"
                    aria-expanded={!hidden}
                    onClick={() =>
                      id &&
                      toggle((old) =>
                        old.includes(id) ? old.filter((k) => k !== id) : [...old, id],
                      )
                    }
                  >
                    {entry.tripHeading}
                    <span aria-hidden="true">{hidden ? '▸' : '▾'}</span>
                  </button>
                )}
                {!hidden && (
                  <button
                    type="button"
                    aria-current={on ? 'true' : undefined}
                    onClick={() => {
                      onSelect(entry.key);
                    }}
                    className={`flex h-11 w-full items-center justify-between gap-2 rounded-btn px-3 text-left text-sm transition-colors ${
                      on ? 'bg-sel font-medium text-ink' : 'text-nav-fg hover:bg-sel'
                    } ${FOCUS_RING}`}
                    data-testid="group-nav"
                    data-key={entry.key}
                    data-count={entry.rows.length}
                  >
                    <span className="truncate" title={entryNavText(entry)}>
                      {entryNavText(entry)}
                    </span>
                    <span className="text-xs font-normal text-muted tabular-nums">
                      {entry.rows.length}
                    </span>
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      </nav>
      {footer !== undefined && <div className="mt-auto flex flex-col items-start">{footer}</div>}
    </div>
  );
}

export function ReviewSections({
  selected,
  select,
}: {
  selected: string | null;
  select: (key: string) => void;
}) {
  return (
    <div className="flex gap-1 rounded-card border border-line p-1 lg:flex-col">
      {[[SECTION_ALL, 'Все подборки'], ...(FEATURES.reels ? [[SECTION_REELS, 'Рилсы']] : [])].map(
        ([key, label]) => (
          <button
            key={key}
            type="button"
            aria-pressed={selected === key}
            className={`flex-1 rounded-btn px-3 py-2.5 text-sm font-medium lg:text-left ${selected === key ? 'bg-sel text-ink' : 'text-nav-fg hover:bg-sel'}`}
            onClick={() => select(key!)}
            data-testid={`review-section-${key!}`}
          >
            {label}
          </button>
        ),
      )}
    </div>
  );
}
