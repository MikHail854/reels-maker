import { useCallback, useEffect, useId, useRef, useState } from 'react';

import { t } from '../app/i18n/ru';
import { useApp } from '../app/store';
import { enhanceStrength, setEnhanceStrength, setTripEnhance, tripEnhanceOn } from './edits';

/** Slider writes are debounced so dragging does not rebuild the plan on every step (UI value). */
const STRENGTH_DEBOUNCE_MS = 200;

/**
 * Parked trip auto-enhance controls (prd 3.20.7; rendered only with `FEATURES.autoEnhance`, inside
 * the carousel editor, prd 3.22.10): the trip switch «Автоулучшение» (prd 3.20.5: clears every
 * carousel / photo switch) and the slider «Сила» 0–100 % in steps of 10; slider writes are
 * debounced and flushed on release / unmount.
 */
export function EnhanceToolbar() {
  const setOverrides = useApp((s) => s.setOverrides);
  const on = useApp((s) => tripEnhanceOn(s.overrides));
  const stored = useApp((s) => Math.round(enhanceStrength(s.overrides) * 100));
  const [draft, setDraft] = useState<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pending = useRef<number | null>(null);
  const switchId = useId();
  const sliderId = useId();
  const percent = draft ?? stored;

  const flush = useCallback(() => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    const value = pending.current;
    pending.current = null;
    if (value === null) return;
    setOverrides((o) => setEnhanceStrength(o, value / 100));
    setDraft(null);
  }, [setOverrides]);

  useEffect(() => flush, [flush]);

  const change = (value: number): void => {
    setDraft(value);
    pending.current = value;
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = setTimeout(flush, STRENGTH_DEBOUNCE_MS);
  };

  return (
    <div
      className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-btn border border-line p-3"
      data-testid="enhance-toolbar"
    >
      <div className="flex items-center gap-2">
        <input
          id={switchId}
          type="checkbox"
          role="switch"
          checked={on}
          onChange={(e) => {
            const enabled = e.target.checked;
            setOverrides((o) => setTripEnhance(o, enabled));
          }}
          className="h-4 w-4 accent-ink"
          data-testid="trip-enhance"
        />
        <label htmlFor={switchId} className="text-sm font-medium">
          {t('review.enhance.trip')}
        </label>
      </div>
      <div className="flex min-w-48 flex-1 items-center gap-2">
        <label htmlFor={sliderId} className="text-sm">
          {t('review.enhance.strength')}
        </label>
        <input
          id={sliderId}
          type="range"
          min={0}
          max={100}
          step={10}
          value={percent}
          aria-valuetext={t('review.enhance.strengthValue', { n: percent })}
          onChange={(e) => {
            change(Number(e.target.value));
          }}
          onPointerUp={flush}
          onKeyUp={flush}
          onBlur={flush}
          className="min-w-0 flex-1 accent-ink"
          data-testid="enhance-strength"
        />
        <output htmlFor={sliderId} className="w-12 text-right text-sm tabular-nums">
          {t('review.enhance.strengthValue', { n: percent })}
        </output>
      </div>
    </div>
  );
}
