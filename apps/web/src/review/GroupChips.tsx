import { t } from '../app/i18n/ru';
import { FOCUS_RING } from '../components/ui/styles';
import type { EntryModel } from './layout';
import { entryNavText } from './navText';

export type GroupNavProps = {
  readonly entries: ReadonlyArray<EntryModel>;
  readonly selectedKey: string | null;
  readonly onSelect: (key: string) => void;
};

/**
 * Review entries as horizontal chips on phones and tablets (prd 3.22.6.9): 36 px high (44 px touch
 * target), radius 18, the selected chip filled (`ink` on `page`), with the carousel count.
 */
export function GroupChips({ entries, selectedKey, onSelect }: GroupNavProps) {
  return (
    <nav aria-label={t('review.groups')} className="-mx-4 overflow-x-auto px-4">
      <ul className="flex gap-2 py-1">
        {entries.map((entry) => {
          const on = entry.key === selectedKey;
          const look = on
            ? 'border-ink bg-ink text-page'
            : 'border-btn-line bg-btn text-btn-fg hover:bg-sel';
          return (
            <li key={entry.key} className="shrink-0">
              <button
                type="button"
                aria-current={on ? 'true' : undefined}
                onClick={() => {
                  onSelect(entry.key);
                }}
                className={`relative flex h-9 items-center gap-2 rounded-[18px] border px-4 text-sm whitespace-nowrap transition-colors before:absolute before:inset-x-0 before:-inset-y-1 before:content-[''] ${look} ${FOCUS_RING}`}
                data-testid="group-chip"
                data-key={entry.key}
                data-count={entry.rows.length}
              >
                <span>
                  {entry.tripHeading && entry.tripHeading + ' · '}
                  {entryNavText(entry)}
                </span>
                <span className={`text-xs tabular-nums ${on ? '' : 'text-muted'}`}>
                  {entry.rows.length}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
