import { SLIDE_FORMATS, type SlideFormat } from '@trip-pack/core';

import { type MessageKey, t } from '../app/i18n/ru';
import { useApp } from '../app/store';
import { Segmented } from '../components/ui/Segmented';

const LABELS: Readonly<Record<SlideFormat, MessageKey>> = {
  '4:5': 'review.format.4:5',
  '3:4': 'review.format.3:4',
  '1:1': 'review.format.1:1',
  original: 'review.format.original',
};

const OPTIONS = SLIDE_FORMATS.map((value) => ({ value, label: t(LABELS[value]) }));

/**
 * «Формат» selector of the review (prd 3.22.3): 4:5 · 3:4 · 1:1 · Без обрезки. A change rebuilds
 * the plan at once through `changeSettings` (overrides kept); for «Без обрезки» the hint
 * «Instagram покажет все слайды в пропорциях первого» is shown.
 */
export function FormatSelector() {
  const format = useApp((s) => s.settings.format);
  const changeSettings = useApp((s) => s.changeSettings);
  return (
    <div className="flex flex-col gap-1.5 lg:items-end" data-testid="format-selector">
      <div className="flex flex-wrap items-center gap-3">
        <span className="text-[13px] text-soft" aria-hidden="true">
          {t('review.format')}
        </span>
        <Segmented
          label={t('review.format')}
          options={OPTIONS}
          value={format}
          onChange={(value) => {
            changeSettings({ format: value });
          }}
          size="sm"
        />
      </div>
      {format === 'original' && (
        <p className="text-xs text-muted" data-testid="format-hint">
          {t('review.format.originalHint')}
        </p>
      )}
    </div>
  );
}
