import type { ComponentPropsWithRef, ReactNode } from 'react';

import { FOCUS_RING } from './styles';

export type IconButtonProps = Omit<ComponentPropsWithRef<'button'>, 'aria-label' | 'children'> & {
  /** Accessible name (required: the button shows only an icon). */
  readonly label: string;
  readonly icon: ReactNode;
};

/**
 * Icon-only button: 44×44 px hit area on mobile, 44×40 px from `sm` (prd 3.22.1 touch targets).
 * The label is also the tooltip.
 */
export function IconButton({ label, icon, type = 'button', className, ...rest }: IconButtonProps) {
  const extra = className === undefined ? '' : ` ${className}`;
  return (
    <button
      type={type}
      aria-label={label}
      title={label}
      className={`inline-flex h-11 min-w-11 shrink-0 items-center justify-center rounded-ctl text-nav-fg transition-colors hover:bg-sel disabled:cursor-not-allowed disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50 sm:h-10 ${FOCUS_RING}${extra}`}
      {...rest}
    >
      {icon}
    </button>
  );
}
