import { SLIDE_FORMATS, type SlideFormat } from '@trip-pack/core';

import { type MessageKey, t } from '../app/i18n/ru';

const LABELS: Readonly<Record<SlideFormat, MessageKey>> = {
  '4:5': 'review.format.4:5',
  '3:4': 'review.format.3:4',
  '1:1': 'review.format.1:1',
  original: 'review.format.original',
};

/** Options of the «Формат» segmented control (review and save-all dialog, prd 3.22.3). */
export const FORMAT_OPTIONS = SLIDE_FORMATS.map((value) => ({ value, label: t(LABELS[value]) }));
