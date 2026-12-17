import { pickedFromDataTransfer, pickedFromFileList } from '@trip-pack/media-web';
import { type DragEvent, useId, useRef, useState } from 'react';

import { dateRangeFromDays, daysFromDateRange } from '../app/dateRange';
import { DEV_TOOLS } from '../app/devTools';
import { t } from '../app/i18n/ru';
import { useApp } from '../app/store';
import { reportRunError } from '../pipeline/errors';
import { ClearAnalysisButton } from '../components/ClearAnalysisButton';
import { DateRangeSection, SettingsValidation } from '../components/DateRangeSection';
import { PageLinks } from '../components/PageLinks';
import { Button } from '../components/ui/Button';

/** prd §5: mobile web is supported up to 500 files. */
export const MOBILE_MAX_FILES = 500;

/** Accepted by the multi-select dialog (prd 3.1.2); ingest filters precisely. */
const ACCEPT = 'image/*,video/*,.heic,.heif,.mov,.m4v';

function isCoarsePointer(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
}

/** Folder pick needs `webkitdirectory` (prd 3.1.1); absent on some mobile browsers. */
function supportsFolderPick(): boolean {
  return typeof document !== 'undefined' && 'webkitdirectory' in document.createElement('input');
}

/**
 * Date range of the next run under «Дополнительно» (prd 3.21, 3.22.4). Pick only runs before a
 * trip (no session), so every change is stored at once: the run reads the stored settings.
 */
function PickDateRange() {
  const range = useApp((s) => s.settings.dateRange);
  const validation = useApp((s) => s.validation);
  const changeSettings = useApp((s) => s.changeSettings);
  const errorId = useId();
  const [days, setDays] = useState(() => daysFromDateRange(range));
  return (
    <>
      <DateRangeSection
        fromDay={days.from}
        toDay={days.to}
        hasRange={range !== null}
        onChange={(end, day) => {
          const next = { ...days, [end]: day };
          setDays(next);
          changeSettings({ dateRange: dateRangeFromDays(next.from, next.to) });
        }}
        {...(validation === null ? {} : { errorId })}
      />
      {validation !== null && <SettingsValidation id={errorId} message={t(validation)} />}
    </>
  );
}

/**
 * Pick screen (prd 3.1.1, 3.22.4, §5): title, privacy line, «Выбрать папку» (primary) /
 * «Выбрать файлы», drop zone, footer with the limits and «Дополнительно» (date range, prd 3.21).
 * Carousel size and look live in the trip settings of Review (prd 3.22.6.5).
 */
export function Pick() {
  const picked = useApp((s) => s.picked);
  const skippedUnreadable = useApp((s) => s.pickSkippedUnreadable);
  const invalid = useApp((s) => s.validation !== null);
  const setPicked = useApp((s) => s.setPicked);
  const startTrip = useApp((s) => s.startTrip);
  const folderInput = useRef<HTMLInputElement>(null);
  const filesInput = useRef<HTMLInputElement>(null);
  const [reading, setReading] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [mobile] = useState(isCoarsePointer);
  const [folderPick] = useState(supportsFolderPick);

  const onInput = (files: FileList | null) => {
    if (files !== null && files.length > 0) setPicked(pickedFromFileList(files));
  };

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragOver(false);
    setReading(true);
    // Entries must be taken synchronously inside the handler (media-web pick.ts).
    pickedFromDataTransfer(event.dataTransfer)
      .then((result) => {
        if (result.files.length > 0 || result.skippedUnreadableCount > 0) {
          setPicked(result.files, result.skippedUnreadableCount);
        }
      })
      .catch((error: unknown) => {
        reportRunError(error, 'drop pick'); // logged once with an id; the selection is kept
      })
      .finally(() => {
        setReading(false);
      });
  };

  return (
    <section
      className="mx-auto flex w-full max-w-[560px] flex-col gap-8 pt-4 pb-10 sm:pt-10"
      data-testid="screen-pick"
    >
      <div className="flex flex-col gap-2">
        <h1 className="text-[28px] leading-tight font-semibold tracking-[-0.02em]">
          {t('pick.title')}
        </h1>
        <p className="text-soft" data-testid="privacy-note">
          {t('pick.privacy')}
        </p>
      </div>

      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => {
          setDragOver(false);
        }}
        onDrop={onDrop}
        data-testid="drop-zone"
        data-drag-over={dragOver}
        className={`flex flex-col items-center gap-4 rounded-card border-2 border-dashed px-4 py-10 text-center transition-colors ${
          dragOver ? 'border-ink bg-sel' : 'border-dash'
        }`}
      >
        <div className="flex flex-wrap justify-center gap-2">
          {folderPick && (
            <Button
              variant="primary"
              onClick={() => folderInput.current?.click()}
              data-testid="pick-folder"
            >
              {t('pick.folder')}
            </Button>
          )}
          <Button
            variant={folderPick ? 'secondary' : 'primary'}
            onClick={() => filesInput.current?.click()}
            data-testid="pick-files"
          >
            {t('pick.files')}
          </Button>
        </div>
        <p className="text-sm text-soft">{t('pick.drop')}</p>
        <input
          ref={(el) => {
            folderInput.current = el;
            if (el) el.webkitdirectory = true;
          }}
          type="file"
          multiple
          tabIndex={-1}
          aria-label={t('pick.folder')}
          className="sr-only"
          data-testid="input-folder"
          onChange={(e) => {
            onInput(e.target.files);
          }}
        />
        <input
          ref={filesInput}
          type="file"
          multiple
          accept={ACCEPT}
          tabIndex={-1}
          aria-label={t('pick.files')}
          className="sr-only"
          data-testid="input-files"
          onChange={(e) => {
            onInput(e.target.files);
          }}
        />
      </div>

      <div aria-live="polite" className="flex flex-col gap-1 text-sm empty:hidden">
        {reading && <p>{t('pick.reading')}</p>}
        {picked.length > 0 && (
          <p className="font-medium" data-testid="picked-count" data-count={picked.length}>
            {t('pick.selected', { n: picked.length })}
          </p>
        )}
        {skippedUnreadable > 0 && (
          <p className="text-amber-800 dark:text-amber-300">
            {t('pick.unreadable', { n: skippedUnreadable })}
          </p>
        )}
        {mobile && (
          <p
            className={
              picked.length > MOBILE_MAX_FILES ? 'text-amber-800 dark:text-amber-300' : 'text-soft'
            }
          >
            {picked.length > MOBILE_MAX_FILES ? t('pick.mobileTooMany') : t('pick.mobileHint')}
          </p>
        )}
      </div>

      {picked.length > 0 && (
        <div className="flex flex-wrap gap-2">
          <Button
            variant="primary"
            disabled={invalid || reading || clearing}
            onClick={() => void startTrip()}
            data-testid="start"
          >
            {t('pick.start')}
          </Button>
          <Button
            variant="ghost"
            onClick={() => {
              setPicked([], 0);
            }}
          >
            {t('pick.clear')}
          </Button>
        </div>
      )}

      {DEV_TOOLS && (
        <ClearAnalysisButton
          label={t('pick.clearCache')}
          doneText={t('pick.cacheCleared')}
          disabled={reading}
          onBusyChange={setClearing}
        />
      )}
      <footer className="flex flex-col gap-4 border-t border-line pt-5">
        <p className="text-xs text-muted">{t('pick.limits')}</p>
        <PickDateRange />
      </footer>
      <PageLinks />
    </section>
  );
}
