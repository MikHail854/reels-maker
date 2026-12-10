import { useState } from 'react';

import { t } from '../app/i18n/ru';
import { appStore, useApp } from '../app/store';
import { type HistoryCommand, isMacPlatform, useUndoShortcuts } from '../app/useUndoShortcuts';
import { IconButton } from './ui/IconButton';
import { RedoIcon, UndoIcon } from './ui/icons';

/** Announcement of the live region; `n` re-mounts the text so a repeat is read again. */
type Announcement = { readonly text: string; readonly n: number };

/**
 * Runs `command` when the store allows it (prd 3.24.1.5: a session exists, no save runs, a step
 * exists); true when it was applied (a failed restore sets the blocking error instead).
 */
function runHistory(command: HistoryCommand): boolean {
  const state = appStore.getState();
  const possible = command === 'undo' ? state.canUndo : state.canRedo;
  if (!possible || state.exporting || state.session === null) return false;
  if (command === 'undo') state.undo();
  else state.redo();
  return appStore.getState().error === null;
}

/**
 * «Отменить» / «Повторить» of the Review and Excluded headers (prd 3.24.1.6), on every width
 * (44 px targets on phones), plus the document shortcuts and the polite live region announcing
 * «Действие отменено» / «Действие повторено». The buttons are disabled via `aria-disabled` (not
 * `disabled`): a button that becomes impossible after its own click keeps the focus (no focus
 * jump, prd 3.24.1.6). Mount once per screen header.
 */
export function UndoRedoButtons() {
  const canUndo = useApp((s) => s.canUndo && !s.exporting && s.session !== null);
  const canRedo = useApp((s) => s.canRedo && !s.exporting && s.session !== null);
  const [announcement, setAnnouncement] = useState<Announcement>({ text: '', n: 0 });
  const [keys] = useState(() => (isMacPlatform() ? '⌘' : 'Ctrl'));

  const run = (command: HistoryCommand): void => {
    if (!runHistory(command)) return;
    const text = t(command === 'undo' ? 'review.undone' : 'review.redone');
    setAnnouncement((a) => ({ text, n: a.n + 1 }));
  };
  useUndoShortcuts(run);

  return (
    <>
      <IconButton
        label={t('review.undo', { keys })}
        icon={<UndoIcon />}
        aria-disabled={!canUndo || undefined}
        aria-keyshortcuts="Control+Z Meta+Z"
        onClick={() => {
          run('undo');
        }}
        data-testid="history-undo"
      />
      <IconButton
        label={t('review.redo', { keys })}
        icon={<RedoIcon />}
        aria-disabled={!canRedo || undefined}
        aria-keyshortcuts="Control+Shift+Z Meta+Shift+Z Control+Y"
        onClick={() => {
          run('redo');
        }}
        data-testid="history-redo"
      />
      <span className="sr-only" aria-live="polite" data-testid="history-announce">
        {announcement.text !== '' && <span key={announcement.n}>{announcement.text}</span>}
      </span>
    </>
  );
}
