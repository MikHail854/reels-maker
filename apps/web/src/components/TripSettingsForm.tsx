import { CAROUSEL_SIZE_MAX, CAROUSEL_SIZE_MIN } from '@trip-pack/core';
import { useId, useState } from 'react';

import { dateRangeFromDays, daysFromDateRange } from '../app/dateRange';
import { t } from '../app/i18n/ru';
import { useApp } from '../app/store';
import { LookPicker } from './LookPicker';

const SIZES = Array.from(
  { length: CAROUSEL_SIZE_MAX - CAROUSEL_SIZE_MIN + 1 },
  (_, i) => CAROUSEL_SIZE_MIN + i,
);

const INPUT =
  'rounded-md border border-neutral-300 px-2 py-1.5 text-sm focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-600';

/**
 * Global trip settings (prd 2.1, 3.11.4): date range, carousel size, look. Before a run every
 * change is stored at once; with a session (Review, T20b) size and look rebuild at once (prd
 * 3.9.4) and the date range waits for "Применить" (a widened range re-ingests, so each typed
 * digit must not start a run).
 *
 * The date range sits in a collapsed «Дополнительно» section (prd 3.21): closed by default, opened
 * on mount and whenever `dateRange` becomes non-null; the user's own toggling is never overridden.
 */
export function TripSettingsForm() {
  const settings = useApp((s) => s.settings);
  const hasSession = useApp((s) => s.session !== null);
  const validation = useApp((s) => s.validation);
  const changeSettings = useApp((s) => s.changeSettings);
  const ids = { from: useId(), to: useId(), size: useId(), error: useId() };
  const stored = daysFromDateRange(settings.dateRange);
  const [days, setDays] = useState(stored);
  const dirty = days.from !== stored.from || days.to !== stored.to;
  // prd 3.21: auto-open when a range is set; adjusted during render, so no closed-frame flash.
  const hasRange = settings.dateRange !== null;
  const [open, setOpen] = useState(hasRange);
  const [hadRange, setHadRange] = useState(hasRange);
  if (hasRange !== hadRange) {
    setHadRange(hasRange);
    if (hasRange) setOpen(true);
  }

  const setDay = (end: 'from' | 'to', value: string) => {
    const next = { ...days, [end]: value };
    setDays(next);
    if (!hasSession) changeSettings({ dateRange: dateRangeFromDays(next.from, next.to) });
  };

  return (
    <section className="flex flex-col gap-4" aria-labelledby={`${ids.size}-title`}>
      <h2 id={`${ids.size}-title`} className="text-lg font-semibold">
        {t('settings.title')}
      </h2>
      <div className="flex flex-col gap-1">
        <label htmlFor={ids.size} className="text-sm font-medium">
          {t('settings.carouselSize')}
        </label>
        <select
          id={ids.size}
          value={settings.carouselSize}
          onChange={(e) => changeSettings({ carouselSize: Number(e.target.value) })}
          className={`${INPUT} w-32`}
          data-testid="carousel-size"
        >
          {SIZES.map((n) => (
            <option key={n} value={n}>
              {t('settings.carouselSizeOption', { n })}
            </option>
          ))}
        </select>
      </div>
      <LookPicker value={settings.look} onChange={(look) => changeSettings({ look })} />
      <details
        open={open}
        onToggle={(e) => {
          setOpen(e.currentTarget.open);
        }}
        data-testid="settings-advanced"
      >
        <summary className="w-fit cursor-pointer rounded-md text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600">
          {t('settings.advanced')}
        </summary>
        <div className="mt-2 flex flex-col gap-3">
          <p className="text-xs text-neutral-500">{t('settings.advancedHint')}</p>
          <div className="flex flex-wrap items-end gap-3">
            <div className="flex flex-col gap-1">
              <label htmlFor={ids.from} className="text-sm font-medium">
                {t('settings.dateFrom')}
              </label>
              <input
                id={ids.from}
                type="date"
                value={days.from}
                onChange={(e) => {
                  setDay('from', e.target.value);
                }}
                aria-describedby={validation ? ids.error : undefined}
                className={INPUT}
                data-testid="date-from"
              />
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor={ids.to} className="text-sm font-medium">
                {t('settings.dateTo')}
              </label>
              <input
                id={ids.to}
                type="date"
                value={days.to}
                onChange={(e) => {
                  setDay('to', e.target.value);
                }}
                aria-describedby={validation ? ids.error : undefined}
                className={INPUT}
                data-testid="date-to"
              />
            </div>
            {hasSession && dirty && (
              <button
                type="button"
                onClick={() => changeSettings({ dateRange: dateRangeFromDays(days.from, days.to) })}
                className="rounded-md border border-neutral-900 px-3 py-1.5 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
                data-testid="date-apply"
              >
                {t('settings.apply')}
              </button>
            )}
          </div>
          <p className="-mt-2 text-xs text-neutral-500">{t('settings.dateHint')}</p>
        </div>
      </details>
      {validation !== null && (
        <p id={ids.error} role="alert" className="text-sm text-red-700" data-testid="validation">
          {t(validation)}
        </p>
      )}
    </section>
  );
}
