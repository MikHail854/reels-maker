import { FOCUS_RING } from './styles';

export type SegmentedOption<T extends string> = {
  readonly value: T;
  readonly label: string;
  readonly disabled?: boolean;
};

export type SegmentedProps<T extends string> = {
  /** Accessible name of the group. */
  readonly label: string;
  readonly options: ReadonlyArray<SegmentedOption<T>>;
  readonly value: T;
  readonly onChange: (value: T) => void;
  /** `dialog`: the darker track used inside dialogs (prd 3.22.1). */
  readonly tone?: 'page' | 'dialog';
  /** `md` 36 px, `sm` 32 px buttons. */
  readonly size?: 'md' | 'sm';
  readonly className?: string;
};

/**
 * Segmented control as on the boards (prd 3.22.1): a 3 px padded track (radius 10) of toggle
 * buttons (radius 8, 32–36 px); the selected one is raised (`segOn` + segment shadow). A group of
 * `aria-pressed` buttons, so each option is reachable with Tab and announced as pressed.
 */
export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
  tone = 'page',
  size = 'md',
  className,
}: SegmentedProps<T>) {
  const track = tone === 'dialog' ? 'bg-seg-dialog' : 'bg-seg';
  // Invisible vertical hit extension: 36 + 2×4 / 32 + 2×6 = 44 px touch target (prd 3.22.1).
  const height = size === 'md' ? 'h-9 before:-inset-y-1' : 'h-8 before:-inset-y-1.5';
  const extra = className === undefined ? '' : ` ${className}`;
  return (
    <div
      role="group"
      aria-label={label}
      className={`inline-flex gap-0.5 rounded-btn p-[3px] ${track}${extra}`}
    >
      {options.map((option) => {
        const on = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={on}
            disabled={option.disabled}
            onClick={() => {
              if (!on) onChange(option.value);
            }}
            className={`${height} relative rounded-ctl before:absolute before:inset-x-0 before:content-['']  px-3 text-[13px] font-medium whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
              on ? 'bg-seg-on text-ink shadow-seg' : 'text-soft hover:text-ink'
            } ${FOCUS_RING}`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
