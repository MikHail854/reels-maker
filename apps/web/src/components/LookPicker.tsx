import { type Look, LOOKS } from '@trip-pack/core';

import { lookKey, t } from '../app/i18n/ru';

type LookPickerProps = {
  readonly value: Look;
  readonly onChange: (look: Look) => void;
  readonly disabled?: boolean;
};

/** Trip color look (prd 2.1, 3.11.4): a native radio group (arrow keys move the choice). */
export function LookPicker({ value, onChange, disabled = false }: LookPickerProps) {
  return (
    <fieldset className="flex flex-col gap-2" disabled={disabled} data-testid="look-picker">
      <legend className="mb-1 text-sm font-medium">{t('settings.look')}</legend>
      <div className="flex flex-wrap gap-2">
        {LOOKS.map((look) => (
          <label
            key={look}
            className="cursor-pointer rounded-full border border-neutral-300 px-3 py-1.5 text-sm has-checked:border-neutral-900 has-checked:bg-neutral-900 has-checked:text-white has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-blue-600"
          >
            <input
              type="radio"
              name="look"
              value={look}
              checked={value === look}
              onChange={() => {
                onChange(look);
              }}
              className="sr-only"
              data-testid={`look-${look}`}
            />
            {t(lookKey(look))}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
