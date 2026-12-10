import { type ReactNode, useId, useRef } from 'react';
import { createPortal } from 'react-dom';

import { t } from '../../app/i18n/ru';
import { useDialogFocus } from './useDialogFocus';
import { CloseIcon } from './icons';
import { IconButton } from './IconButton';
import { escapeOrTrap } from './overlay';

export type DialogProps = {
  readonly open: boolean;
  /** Esc, the close button and a click on the overlay call it. */
  readonly onClose: () => void;
  /**
   * False while the dialog must stay open (e.g. a running save): no close button, Esc and an
   * overlay click do nothing. Default true.
   */
  readonly dismissible?: boolean;
  /** Heading; also the dialog's accessible name (`aria-labelledby`). */
  readonly title: string;
  readonly children: ReactNode;
  /** Actions row at the bottom (buttons). */
  readonly footer?: ReactNode;
  /** Max width from `sm` (Tailwind class), default `sm:max-w-lg`. */
  readonly widthClassName?: string;
  readonly testId?: string;
};

function DialogPanel({
  onClose,
  dismissible = true,
  title,
  children,
  footer,
  widthClassName = 'sm:max-w-lg',
  testId,
}: Omit<DialogProps, 'open'>) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const trap = useDialogFocus(ref);
  // Portal: the overlay must not be trapped in the stacking context of e.g. the sticky header.
  return createPortal(
    <div
      className="fixed inset-0 z-40 flex items-end justify-center bg-overlay sm:items-center sm:p-4"
      onMouseDown={(event) => {
        if (dismissible && event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={escapeOrTrap(dismissible ? onClose : () => undefined, trap)}
        className={`flex max-h-[90dvh] w-full flex-col gap-4 overflow-auto rounded-t-card bg-panel p-5 text-ink shadow-dialog outline-none sm:rounded-card sm:p-6 ${widthClassName}`}
        data-testid={testId}
      >
        <div className="flex items-start justify-between gap-3">
          <h2 id={titleId} className="pt-2 text-lg font-semibold">
            {title}
          </h2>
          {dismissible && (
            <IconButton label={t('dialog.close')} icon={<CloseIcon />} onClick={onClose} />
          )}
        </div>
        {children}
        {footer !== undefined && <div className="flex flex-wrap justify-end gap-2">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

/**
 * Modal dialog (prd 3.22.1): overlay .45, dialog shadow, radius 16. Focus moves inside on open,
 * Tab is trapped, Esc closes, focus returns to the opener on close (`useDialogFocus`).
 */
export function Dialog({ open, ...rest }: DialogProps) {
  if (!open) return null;
  return <DialogPanel {...rest} />;
}
