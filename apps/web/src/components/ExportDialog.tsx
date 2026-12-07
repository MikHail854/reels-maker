import { t } from '../app/i18n/ru';
import {
  type ExportChoice,
  type ExportSummary,
  type ExportTarget,
  sizeParts,
} from '../export/summary';

type ExportDialogProps = {
  readonly choice: ExportChoice;
  readonly onChoice: (choice: ExportChoice) => void;
  /** `showDirectoryPicker` exists (prd 2.4: the folder target only then). */
  readonly directorySupported: boolean;
  readonly tripName: string;
  readonly onTripName: (name: string) => void;
  readonly summary: ExportSummary;
  /** Must call `pickExportDirectory` synchronously (user gesture) for a directory target. */
  readonly onStart: () => void;
};

const FOCUS =
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600';

const TARGETS: ReadonlyArray<{ target: ExportTarget; label: 'zip' | 'directory' }> = [
  { target: 'zip', label: 'zip' },
  { target: 'directory', label: 'directory' },
];

function TargetPicker({ choice, onChoice, directorySupported }: ExportDialogProps) {
  const targets = directorySupported ? TARGETS : TARGETS.filter((x) => x.target === 'zip');
  return (
    <fieldset className="flex flex-col gap-2" data-testid="export-target">
      <legend className="mb-1 text-sm font-medium">{t('export.target')}</legend>
      {targets.map(({ target, label }) => (
        <label
          key={target}
          className="flex cursor-pointer flex-col rounded-lg border border-neutral-300 p-3 has-checked:border-neutral-900 has-checked:bg-neutral-50 has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-blue-600"
        >
          <span className="flex items-center gap-2 text-sm font-medium">
            <input
              type="radio"
              name="export-target"
              value={target}
              checked={choice.target === target}
              onChange={() => {
                onChoice({ ...choice, target });
              }}
              data-testid={`export-target-${target}`}
            />
            {t(`export.target.${label}`)}
          </span>
          <span className="pl-6 text-xs text-neutral-600">{t(`export.target.${label}Hint`)}</span>
        </label>
      ))}
      {!directorySupported && (
        <p className="text-xs text-neutral-600" data-testid="export-no-directory">
          {t('export.target.noDirectory')}
        </p>
      )}
    </fieldset>
  );
}

/** Originals toggles (prd 3.17.2: both targets, default on). */
function OriginalsToggles({ choice, onChoice }: ExportDialogProps) {
  return (
    <div className="flex flex-col gap-2">
      <label className="flex items-start gap-2 text-sm">
        <input
          type="checkbox"
          checked={choice.originals}
          onChange={(e) => {
            onChoice({ ...choice, originals: e.target.checked });
          }}
          className="mt-0.5"
          data-testid="export-originals"
        />
        <span className="flex flex-col">
          <span className="font-medium">{t('export.originals')}</span>
          <span className="text-xs text-neutral-600">{t('export.originalsHint')}</span>
        </span>
      </label>
      {choice.originals && (
        <label className="flex items-center gap-2 pl-6 text-sm">
          <input
            type="checkbox"
            checked={choice.includeVideos}
            onChange={(e) => {
              onChoice({ ...choice, includeVideos: e.target.checked });
            }}
            data-testid="export-videos"
          />
          {t('export.videos')}
        </label>
      )}
    </div>
  );
}

/** `1,4 ГБ` / `350 МБ` (prd 3.17.2). */
function formatSize(bytes: number): string {
  const { value, unit } = sizeParts(bytes);
  return t(`export.size.${unit}`, { n: value });
}

function SummaryList({ summary }: { summary: ExportSummary }) {
  return (
    <div
      className="flex flex-col gap-1 rounded-lg bg-neutral-100 p-3 text-sm"
      data-testid="export-summary"
    >
      <p className="font-medium">{t('export.summary.title')}</p>
      <ul className="flex flex-col gap-0.5">
        <li data-testid="export-summary-carousels" data-count={summary.carousels}>
          {t('export.summary.carousels', { n: summary.carousels })}
        </li>
        <li data-testid="export-summary-slides" data-count={summary.slides}>
          {t('export.summary.slides', { n: summary.slides })}
        </li>
        {summary.originals > 0 && (
          <li
            data-testid="export-summary-originals"
            data-count={summary.originals}
            data-bytes={summary.originalsBytes}
          >
            {t('export.summary.originals', {
              n: summary.originals,
              size: formatSize(summary.originalsBytes),
            })}
          </li>
        )}
        {summary.zipParts > 1 && (
          <li data-testid="export-summary-parts" data-count={summary.zipParts}>
            {t('export.summary.parts', { n: summary.zipParts })}
          </li>
        )}
        {summary.skippedCarousels > 0 && (
          <li className="text-neutral-600">
            {t('export.summary.skipped', { n: summary.skippedCarousels })}
          </li>
        )}
      </ul>
      {summary.files === 0 && (
        <p className="text-neutral-700" data-testid="export-nothing">
          {t('export.summary.nothing')}
        </p>
      )}
    </div>
  );
}

/**
 * Export settings (prd 2.4, prd 3.12, prd 3.17.2): target (ZIP / folder when supported), sorted
 * originals (+ videos, default on) for both targets, editable `<TripName>`, what will be saved
 * (originals size, ZIP part estimate), «Сохранить».
 */
export function ExportDialog(props: ExportDialogProps) {
  const { tripName, onTripName, summary, onStart } = props;
  return (
    <div className="flex flex-col gap-4" data-testid="export-dialog">
      <TargetPicker {...props} />
      <OriginalsToggles {...props} />
      <label className="flex flex-col gap-1 text-sm">
        <span className="font-medium">{t('export.name')}</span>
        <input
          type="text"
          value={tripName}
          onChange={(e) => {
            onTripName(e.target.value);
          }}
          className={`rounded-md border border-neutral-300 px-3 py-2 ${FOCUS}`}
          aria-describedby="export-name-hint"
          data-testid="export-name"
        />
        <span id="export-name-hint" className="text-xs text-neutral-600">
          {t('export.nameHint')}
        </span>
      </label>
      <SummaryList summary={summary} />
      <p className="text-xs text-green-800">{t('export.privacy')}</p>
      <button
        type="button"
        onClick={onStart}
        disabled={summary.files === 0}
        className={`self-start rounded-md bg-neutral-900 px-5 py-2 text-sm font-medium text-white hover:bg-neutral-700 disabled:cursor-not-allowed disabled:opacity-50 ${FOCUS}`}
        data-testid="export-start"
      >
        {t('export.start')}
      </button>
    </div>
  );
}
