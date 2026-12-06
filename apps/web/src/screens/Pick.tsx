import { pickedFromDataTransfer, pickedFromFileList } from '@trip-pack/media-web';
import { type DragEvent, useRef, useState } from 'react';

import { t } from '../app/i18n/ru';
import { useApp } from '../app/store';
import { reportRunError } from '../pipeline/errors';
import { TripSettingsForm } from '../components/TripSettingsForm';

/** prd §5: mobile web is supported up to 500 files. */
export const MOBILE_MAX_FILES = 500;

/** Accepted by the multi-select dialog (prd 3.1.2); ingest filters precisely. */
const ACCEPT = 'image/*,video/*,.heic,.heif,.mov,.m4v';

const BUTTON =
  'rounded-md px-4 py-2 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:cursor-not-allowed disabled:opacity-50';

function isCoarsePointer(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
}

/** Folder pick needs `webkitdirectory` (prd 3.1.1); absent on some mobile browsers. */
function supportsFolderPick(): boolean {
  return typeof document !== 'undefined' && 'webkitdirectory' in document.createElement('input');
}

/** Pick screen (prd 3.1.1, §5): folder / multi-select / drag&drop, settings, privacy note. */
export function Pick() {
  const picked = useApp((s) => s.picked);
  const skippedUnreadable = useApp((s) => s.pickSkippedUnreadable);
  const invalid = useApp((s) => s.validation !== null);
  const setPicked = useApp((s) => s.setPicked);
  const startTrip = useApp((s) => s.startTrip);
  const folderInput = useRef<HTMLInputElement>(null);
  const filesInput = useRef<HTMLInputElement>(null);
  const [reading, setReading] = useState(false);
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
    <section className="flex flex-col gap-6" data-testid="screen-pick">
      <div className="flex flex-col gap-2">
        <h1 className="text-2xl font-semibold">{t('pick.title')}</h1>
        <p className="text-base text-neutral-700">{t('app.tagline')}</p>
        <p className="text-sm font-medium text-green-800" data-testid="privacy-note">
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
        className={`flex flex-col items-center gap-3 rounded-xl border-2 border-dashed p-6 text-center ${
          dragOver ? 'border-blue-600 bg-blue-50' : 'border-neutral-300'
        }`}
      >
        <div className="flex flex-wrap justify-center gap-2">
          {folderPick && (
            <button
              type="button"
              onClick={() => folderInput.current?.click()}
              className={`${BUTTON} bg-neutral-900 text-white hover:bg-neutral-700`}
              data-testid="pick-folder"
            >
              {t('pick.folder')}
            </button>
          )}
          <button
            type="button"
            onClick={() => filesInput.current?.click()}
            className={`${BUTTON} border border-neutral-900 hover:bg-neutral-100`}
            data-testid="pick-files"
          >
            {t('pick.files')}
          </button>
        </div>
        <p className="text-sm text-neutral-600">{t('pick.drop')}</p>
        <p className="text-xs text-neutral-500">{t('pick.limits')}</p>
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

      <div aria-live="polite" className="flex flex-col gap-1 text-sm">
        {reading && <p>{t('pick.reading')}</p>}
        {picked.length > 0 && (
          <p data-testid="picked-count" data-count={picked.length}>
            {t('pick.selected', { n: picked.length })}
          </p>
        )}
        {skippedUnreadable > 0 && (
          <p className="text-amber-800">{t('pick.unreadable', { n: skippedUnreadable })}</p>
        )}
        {mobile && (
          <p className={picked.length > MOBILE_MAX_FILES ? 'text-amber-800' : 'text-neutral-600'}>
            {picked.length > MOBILE_MAX_FILES ? t('pick.mobileTooMany') : t('pick.mobileHint')}
          </p>
        )}
      </div>

      <TripSettingsForm />

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={picked.length === 0 || invalid || reading}
          onClick={() => void startTrip()}
          className={`${BUTTON} bg-blue-700 text-white hover:bg-blue-800`}
          data-testid="start"
        >
          {t('pick.start')}
        </button>
        {picked.length > 0 && (
          <button
            type="button"
            onClick={() => {
              setPicked([], 0);
            }}
            className={`${BUTTON} border border-neutral-300 hover:bg-neutral-100`}
          >
            {t('pick.clear')}
          </button>
        )}
      </div>
    </section>
  );
}
