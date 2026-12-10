import { useRef, useState } from 'react';

import { t } from '../app/i18n/ru';
import { Button } from '../components/ui/Button';
import { SlidersIcon } from '../components/ui/icons';
import { TripSettingsPopover } from './TripSettingsPopover';

/**
 * «Настройки поездки» (prd 3.22.6.2): a ghost button opening the trip settings popover
 * (prd 3.22.6.5).
 */
export function TripSettingsButton({ className }: { readonly className?: string }) {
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
      <TripSettingsPopover
        open={open}
        onClose={() => {
          setOpen(false);
        }}
        anchorRef={anchor}
      />
    </>
  );
}
