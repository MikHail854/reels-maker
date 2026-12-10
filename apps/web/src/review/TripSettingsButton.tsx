import { useRef, useState } from 'react';

import { t } from '../app/i18n/ru';
import { useApp } from '../app/store';
import { TripSettingsForm } from '../components/TripSettingsForm';
import { Button } from '../components/ui/Button';
import { SlidersIcon } from '../components/ui/icons';
import { Popover } from '../components/ui/Popover';

/**
 * «Настройки поездки» (prd 3.22.6.2): a ghost button opening the trip settings in a popover. Until
 * the settings popover of prd 3.22.6.5 (T62) it shows the existing settings form and
 * «Пересобрать» (new seed, overrides kept, prd 3.11.4).
 */
export function TripSettingsButton({ className }: { readonly className?: string }) {
  const rebuildNewSeed = useApp((s) => s.rebuildNewSeed);
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        ref={anchor}
        variant="ghost"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          setOpen(true);
        }}
        className={className}
        data-testid="trip-settings"
      >
        <SlidersIcon />
        {t('review.tripSettings')}
      </Button>
      <Popover
        open={open}
        onClose={() => {
          setOpen(false);
        }}
        anchorRef={anchor}
        label={t('review.tripSettings')}
        className="w-[340px] p-5"
        testId="trip-settings-popover"
      >
        <div className="flex flex-col gap-4">
          <TripSettingsForm />
          <Button
            className="self-start"
            onClick={() => {
              rebuildNewSeed();
            }}
            data-testid="rebuild"
          >
            {t('settings.rebuild')}
          </Button>
        </div>
      </Popover>
    </>
  );
}
