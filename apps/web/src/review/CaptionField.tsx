import { CAPTION_TEXT_MAX } from '@trip-pack/core';
import { type KeyboardEvent, useCallback, useEffect, useRef, useState } from 'react';

import { t } from '../app/i18n/ru';
import { Button } from '../components/ui/Button';
import { IconButton } from '../components/ui/IconButton';
import { RefreshIcon } from '../components/ui/icons';
import { FOCUS_RING } from '../components/ui/styles';

/** prd 3.22.8.1: an edit is written to the overrides 500 ms after the last keystroke. */
export const CAPTION_EDIT_DEBOUNCE_MS = 500;

/** Writes text to the system clipboard (`navigator.clipboard.writeText`). */
export type ClipboardWriter = (text: string) => Promise<void>;

// async: a missing `navigator.clipboard` (insecure context) becomes a rejection, not a throw.
const writeClipboard: ClipboardWriter = async (text) => navigator.clipboard.writeText(text);

export type CaptionFieldProps = {
  /** Short title of the carousel (accessible names). */
  readonly title: string;
  /** Displayed caption: the user's text or the generated one (prd 3.22.8.1). */
  readonly text: string;
  /** `text` is the user's edit. */
  readonly edited: boolean;
  /** Writes the edited text; `""` (a cleared field) removes the user's text (prd 3.22.8.1). */
  readonly onCommit: (text: string) => void;
  /** «Другой вариант»: next generated variant, the user's text removed (prd 3.22.8.1). */
  readonly onOtherVariant: () => void;
  /** Shows a toast («Скопировано» or the copy failure). */
  readonly onNotice: (message: string) => void;
  /** Clipboard writer (tests replace it). */
  readonly copy?: ClipboardWriter;
};

/**
 * Debounced writes of the field (prd 3.22.8.1): `schedule` restarts the 500 ms timer, `flush`
 * writes the pending text at once (blur, Enter, unmount) — an edit is never lost.
 */
function useDebouncedCommit(onCommit: (text: string) => void) {
  const pending = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const commitRef = useRef(onCommit);
  useEffect(() => {
    commitRef.current = onCommit;
  }, [onCommit]);

  // Only refs inside: stable callbacks, safe to call from the timer and the unmount cleanup.
  const flush = useCallback((): void => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    const text = pending.current;
    pending.current = null;
    if (text !== null) commitRef.current(text);
  }, []);

  const schedule = useCallback(
    (text: string): void => {
      pending.current = text;
      if (timer.current !== null) clearTimeout(timer.current);
      timer.current = setTimeout(flush, CAPTION_EDIT_DEBOUNCE_MS);
    },
    [flush],
  );

  useEffect(() => flush, [flush]);
  return { schedule, flush };
}

/**
 * Caption row of a carousel (prd 3.22.8): an editable one-line field with the caption draft,
 * «Другой вариант» (refresh icon) and «Скопировать» (clipboard + toast «Скопировано»). While the
 * field has focus it shows what the user types (a cleared field stays empty); on blur it shows the
 * displayed caption again — the generated one after a clear.
 */
export function CaptionField({
  title,
  text,
  edited,
  onCommit,
  onOtherVariant,
  onNotice,
  copy = writeClipboard,
}: CaptionFieldProps) {
  /** The user's text while the field has focus; `null` = show `text`. */
  const [draft, setDraft] = useState<string | null>(null);
  const { schedule, flush } = useDebouncedCommit(onCommit);

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Enter') flush();
  };

  const onCopy = (): void => {
    const value = draft !== null && draft.trim() !== '' ? draft.trim() : text;
    // The executor turns a writer that throws synchronously into a rejection (failure toast).
    new Promise<void>((resolve) => {
      resolve(copy(value));
    }).then(
      () => {
        onNotice(t('review.caption.copied'));
      },
      () => {
        onNotice(t('review.caption.copyFailed'));
      },
    );
  };

  return (
    <div className="flex min-w-0 items-center gap-1 lg:gap-2" data-testid="caption-row">
      <input
        type="text"
        value={draft ?? text}
        maxLength={CAPTION_TEXT_MAX}
        aria-label={t('review.caption.label', { title })}
        onFocus={() => {
          setDraft(text);
        }}
        onChange={(event) => {
          setDraft(event.target.value);
          schedule(event.target.value);
        }}
        onBlur={() => {
          flush();
          setDraft(null);
        }}
        onKeyDown={onKeyDown}
        className={`h-11 min-w-0 flex-1 rounded-ctl border border-btn-line bg-btn px-3 text-sm text-ink sm:h-10 ${FOCUS_RING}`}
        data-testid="caption-input"
        data-edited={edited}
      />
      <IconButton
        label={t('review.caption.otherLabel', { title })}
        title={t('review.caption.other')}
        icon={<RefreshIcon />}
        onClick={() => {
          flush();
          setDraft(null);
          onOtherVariant();
        }}
        data-testid="caption-other"
      />
      <Button
        size="sm"
        aria-label={t('review.caption.copyLabel', { title })}
        onClick={onCopy}
        data-testid="caption-copy"
      >
        {t('review.caption.copy')}
      </Button>
    </div>
  );
}
