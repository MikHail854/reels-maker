/** Visible keyboard focus ring of the design primitives (reels-conventions §5). */
export const FOCUS_RING =
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost';
export type ButtonSize = 'md' | 'sm';

// prd 3.22.1: primary = text colour on background, 40 px, radius 10, padding 0 20, weight 500.
const VARIANT: Readonly<Record<ButtonVariant, string>> = {
  primary: 'bg-primary text-primary-fg hover:opacity-90',
  secondary: 'border border-btn-line bg-btn text-btn-fg hover:bg-sel',
  ghost: 'text-nav-fg hover:bg-sel',
};

// prd 3.22.1: md 40 px (44 px on phones for the touch target) / radius 10; small 32 px / radius 8 / 13 px text. The small size gets an
// invisible ±6 px hit extension, so its touch target is 44 px (prd 3.22.1, mobile).
const SIZE: Readonly<Record<ButtonSize, string>> = {
  md: 'h-11 rounded-btn px-5 text-sm sm:h-10',
  sm: "relative h-8 rounded-ctl px-3 text-[13px] before:absolute before:inset-x-0 before:-inset-y-1.5 before:content-['']",
};

/** Class list of a button; shared with links styled as buttons. */
export function buttonClass(variant: ButtonVariant = 'secondary', size: ButtonSize = 'md'): string {
  return `inline-flex shrink-0 items-center justify-center gap-2 font-medium whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${VARIANT[variant]} ${SIZE[size]} ${FOCUS_RING}`;
}
