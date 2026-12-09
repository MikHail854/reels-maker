import { t } from '../../app/i18n/ru';
import { MinusIcon, PlusIcon } from './icons';
import { IconButton } from './IconButton';

export type StepperProps = {
  /** Accessible name of the group (what is counted). */
  readonly label: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly step?: number;
  readonly onChange: (value: number) => void;
  /** Shown value (default: the number). */
  readonly format?: (value: number) => string;
  readonly className?: string;
};

/**
 * − value + counter clamped to `[min, max]`; the buttons are «Меньше» / «Больше». At a limit the
 * button is `aria-disabled` (not `disabled`), so keyboard focus stays on it instead of falling to
 * the body.
 */
export function Stepper({
  label,
  value,
  min,
  max,
  step = 1,
  onChange,
  format = String,
  className,
}: StepperProps) {
  const extra = className === undefined ? '' : ` ${className}`;
  return (
    <div
      role="group"
      aria-label={label}
      className={`inline-flex items-center gap-1 rounded-btn border border-btn-line bg-btn${extra}`}
    >
      <IconButton
        label={t('stepper.dec')}
        icon={<MinusIcon />}
        aria-disabled={value <= min}
        onClick={() => {
          if (value > min) onChange(Math.max(min, value - step));
        }}
      />
      <output aria-live="polite" className="min-w-8 text-center text-sm font-medium tabular-nums">
        {format(value)}
      </output>
      <IconButton
        label={t('stepper.inc')}
        icon={<PlusIcon />}
        aria-disabled={value >= max}
        onClick={() => {
          if (value < max) onChange(Math.min(max, value + step));
        }}
      />
    </div>
  );
}
