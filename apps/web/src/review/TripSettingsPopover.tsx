import { CAROUSEL_SIZE_MAX, CAROUSEL_SIZE_MIN, LOOKS } from '@trip-pack/core';
import { type RefObject, useId, useState } from 'react';

import { lookKey, t } from '../app/i18n/ru';
import { useApp } from '../app/store';
import { DateRangeSection, SettingsValidation } from '../components/DateRangeSection';
import { Button } from '../components/ui/Button';
import { Popover } from '../components/ui/Popover';
import { Segmented } from '../components/ui/Segmented';
import { Stepper } from '../components/ui/Stepper';
import {
  clampCarouselSize,
  draftChange,
  draftOf,
  draftRange,
  type TripSettingsDraft,
} from './tripSettingsDraft';

const LOOK_OPTIONS = LOOKS.map((value) => ({ value, label: t(lookKey(value)) }));

export type TripSettingsPopoverProps = {
  readonly open: boolean;
  /** Called after «Применить» / «Подобрать другие кадры» and on Esc / outside click (discard). */
  readonly onClose: () => void;
  readonly anchorRef: RefObject<HTMLElement | null>;
};

/**
 * Body of the popover. Mounted on every open (the Popover renders nothing while closed), so the
 * draft always starts from the current settings and a discarded draft is gone.
 */
function TripSettingsPanel({ onClose }: { readonly onClose: () => void }) {
  const carouselSize = useApp((s) => s.settings.carouselSize);
  const look = useApp((s) => s.settings.look);
  const dateRange = useApp((s) => s.settings.dateRange);
  const settings = { carouselSize, look, dateRange };
  const validation = useApp((s) => s.validation);
  const changeSettings = useApp((s) => s.changeSettings);
  const rebuildNewSeed = useApp((s) => s.rebuildNewSeed);
  const errorId = useId();
  const [draft, setDraft] = useState<TripSettingsDraft>(() => draftOf(settings));
  const clearValidation = useApp((s) => s.clearValidation);
  const edit = (patch: Partial<TripSettingsDraft>): void => {
    // The message belongs to the applied draft; editing it makes the message stale.
    if (validation !== null) clearValidation();
    setDraft((current) => ({ ...current, ...patch }));
  };

  // prd 3.22.6.5: «Применить» rebuilds with the edited values; an invalid value keeps the
  // popover open with the message (the store leaves the settings unchanged).
  const apply = (): void => {
    const change = draftChange(settings, draft);
    if (Object.keys(change).length === 0 || changeSettings(change) !== 'invalid') onClose();
  };
  // prd 3.22.6.5: new seed, overrides kept; the edited values go into the same rebuild.
  const reshuffle = (): void => {
    if (rebuildNewSeed(draftChange(settings, draft)) !== 'invalid') onClose();
  };

  return (
    <div className="flex flex-col gap-5">
      <h2 className="text-base font-semibold">{t('review.tripSettings')}</h2>
      <div className="flex flex-col gap-2">
        <p className="text-sm font-medium" aria-hidden="true">
          {t('settings.carouselSize')}
        </p>
        <Stepper
          label={t('settings.carouselSize')}
          value={draft.carouselSize}
          min={CAROUSEL_SIZE_MIN}
          max={CAROUSEL_SIZE_MAX}
          format={(n) => t('settings.carouselSizeValue', { n })}
          onChange={(n) => {
            edit({ carouselSize: clampCarouselSize(n) });
          }}
          className="self-start"
        />
        <p className="text-xs text-muted">{t('settings.carouselSizeHint')}</p>
      </div>
      <div className="flex flex-col gap-2">
        <p className="text-sm font-medium" aria-hidden="true">
          {t('settings.look')}
        </p>
        <Segmented
          label={t('settings.look')}
          options={LOOK_OPTIONS}
          value={draft.look}
          onChange={(look) => {
            edit({ look });
          }}
          tone="dialog"
          size="sm"
          // One row from `sm`; on phones, where four do not fit, an even 2 × 2 grid.
          className="self-stretch max-sm:grid max-sm:grid-cols-2 sm:self-start"
        />
      </div>
      <DateRangeSection
        fromDay={draft.fromDay}
        toDay={draft.toDay}
        hasRange={draftRange(draft) !== null}
        summary={t('settings.advancedDates')}
        onChange={(end, day) => {
          edit(end === 'from' ? { fromDay: day } : { toDay: day });
        }}
        {...(validation === null ? {} : { errorId: errorId })}
      />
      {validation !== null && <SettingsValidation id={errorId} message={t(validation)} />}
      <div className="flex flex-col-reverse gap-2 border-t border-line pt-4 sm:flex-row sm:justify-end">
        <Button onClick={reshuffle} data-testid="rebuild">
          {t('settings.reshuffle')}
        </Button>
        <Button variant="primary" onClick={apply} data-testid="settings-apply">
          {t('settings.apply')}
        </Button>
      </div>
    </div>
  );
}

/**
 * Trip settings popover (prd 3.22.6.5): «Фото в карусели» stepper «до {n}» 3–20 with the hint,
 * «Цвет» segmented, «Дополнительно: даты поездки» (prd 3.21); footer «Подобрать другие кадры»
 * (new seed, overrides kept) and «Применить». Edits are a draft until one of the two buttons;
 * Esc / an outside click discards them. Focus is trapped while open (Popover).
 */
export function TripSettingsPopover({ open, onClose, anchorRef }: TripSettingsPopoverProps) {
  const clearValidation = useApp((s) => s.clearValidation);
  const close = (): void => {
    clearValidation(); // a message about a discarded draft must not outlive it
    onClose();
  };
  return (
    <Popover
      open={open}
      onClose={close}
      anchorRef={anchorRef}
      label={t('review.tripSettings')}
      // Phones: the panel is clamped to the viewport width; tall content scrolls inside it.
      className="max-h-[calc(100dvh-16px)] w-[400px] overflow-y-auto p-5"
      testId="trip-settings-popover"
    >
      <TripSettingsPanel onClose={close} />
    </Popover>
  );
}
