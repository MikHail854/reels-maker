import { type ReactNode, useId, useState } from 'react';

import { t } from '../app/i18n/ru';
import { FOCUS_RING } from './ui/styles';

export type DateRangeSectionProps = {
  /** `<input type="date">` values; `''` = open end. */
  readonly fromDay: string;
  readonly toDay: string;
  readonly onChange: (end: 'from' | 'to', day: string) => void;
  /** A range is set: the section opens (prd 3.21). */
  readonly hasRange: boolean;
  /** Summary text (default «Дополнительно»). */
  readonly summary?: string;
  /** Id of the validation message the inputs are described by. */
  readonly errorId?: string;
};

const INPUT = `h-10 rounded-ctl border border-btn-line bg-btn px-2 text-sm text-ink ${FOCUS_RING}`;

/**
 * Date range of the trip (prd 3.1.7) in a collapsed «Дополнительно» section (prd 3.21): closed by
 * default, opened on mount and whenever `hasRange` becomes true; the user's own toggling is never
 * overridden. Controlled: the parent decides when a value is stored (Pick at once, the trip
 * settings popover on «Применить», prd 3.22.6.5).
 */
export function DateRangeSection({
  fromDay,
  toDay,
  onChange,
  hasRange,
  summary = t('settings.advanced'),
  errorId,
}: DateRangeSectionProps): ReactNode {
  const ids = { from: useId(), to: useId() };
  // prd 3.21: auto-open when a range is set; adjusted during render, so no closed-frame flash.
  const [open, setOpen] = useState(hasRange);
  const [hadRange, setHadRange] = useState(hasRange);
  if (hasRange !== hadRange) {
    setHadRange(hasRange);
    if (hasRange) setOpen(true);
  }

  return (
    <details
      open={open}
      onToggle={(e) => {
        setOpen(e.currentTarget.open);
      }}
      data-testid="settings-advanced"
    >
      <summary className={`w-fit cursor-pointer rounded-ctl text-sm font-medium ${FOCUS_RING}`}>
        {summary}
      </summary>
      <div className="mt-3 flex flex-col gap-3">
        <p className="text-xs text-muted">{t('settings.advancedHint')}</p>
        <div className="flex flex-wrap items-end gap-3">
          <div className="flex flex-col gap-1">
            <label htmlFor={ids.from} className="text-[13px] text-soft">
              {t('settings.dateFrom')}
            </label>
            <input
              id={ids.from}
              type="date"
              value={fromDay}
              onChange={(e) => {
                onChange('from', e.target.value);
              }}
              aria-describedby={errorId}
              className={INPUT}
              data-testid="date-from"
            />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor={ids.to} className="text-[13px] text-soft">
              {t('settings.dateTo')}
            </label>
            <input
              id={ids.to}
              type="date"
              value={toDay}
              onChange={(e) => {
                onChange('to', e.target.value);
              }}
              aria-describedby={errorId}
              className={INPUT}
              data-testid="date-to"
            />
          </div>
        </div>
        <p className="text-xs text-muted">{t('settings.dateHint')}</p>
      </div>
    </details>
  );
}

/** Validation message of the settings (prd 2.1), announced as an alert. */
export function SettingsValidation({
  id,
  message,
}: {
  readonly id: string;
  readonly message: string;
}): ReactNode {
  return (
    <p
      id={id}
      role="alert"
      className="text-sm text-red-700 dark:text-red-300"
      data-testid="validation"
    >
      {message}
    </p>
  );
}
