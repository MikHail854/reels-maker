/** Props of {@link ProgressBar}. */
export type ProgressBarProps = {
  /** Done units (clamped to `0..max`). */
  readonly value: number;
  /** Total units; 0 shows an empty bar. */
  readonly max: number;
  /** Accessible name (`aria-label`). */
  readonly label: string;
  /** Track colour: `line` on the page (default), the segmented-control fill inside a dialog. */
  readonly tone?: 'page' | 'dialog';
  readonly className?: string;
  readonly testId?: string;
};

const TRACK: Readonly<Record<NonNullable<ProgressBarProps['tone']>, string>> = {
  page: 'bg-line',
  dialog: 'bg-seg-dialog',
};

/**
 * Thin progress bar (prd 3.24.3.1): 4 px, full width, text colour on the track, width transition
 * 200 ms; `role="progressbar"` with `aria-valuemin 0`, `aria-valuemax max`, `aria-valuenow value`.
 */
export function ProgressBar({
  value,
  max,
  label,
  tone = 'page',
  className,
  testId,
}: ProgressBarProps) {
  const now = Math.min(Math.max(value, 0), Math.max(max, 0));
  const pct = max > 0 ? (now / max) * 100 : 0;
  const extra = className === undefined ? '' : ` ${className}`;
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={now}
      className={`h-1 w-full overflow-hidden rounded-full ${TRACK[tone]}${extra}`}
      data-testid={testId}
    >
      <div
        className="h-full bg-ink transition-[width] duration-200 ease-out"
        style={{ width: `${String(pct)}%` }}
      />
    </div>
  );
}
