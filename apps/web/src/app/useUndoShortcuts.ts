/**
 * Undo / redo keyboard shortcuts of the Review and Excluded screens (prd 3.24.1.6): Ctrl/⌘+Z =
 * undo; Ctrl/⌘+Shift+Z and Ctrl+Y = redo. Listened to on the document; ignored when the focus is
 * in an `input`, `textarea` or `contenteditable` (the native text undo wins), while a dialog /
 * popover / drawer / viewer is open (all of them are `role="dialog"`), and for events another
 * handler already took (`defaultPrevented`). A handled shortcut is `preventDefault`ed.
 */
import { useEffect, useRef } from 'react';

/** A history command of the shortcuts. */
export type HistoryCommand = 'undo' | 'redo';

/** The key fields of a `KeyboardEvent` the shortcut matching reads. */
export type ShortcutKeys = Pick<
  KeyboardEvent,
  'key' | 'code' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'
>;

/**
 * Latin letter of the key, lower case: `key` when it is a Latin letter, else the physical `code`
 * (`KeyZ`) — so the shortcuts also work on the Russian layout (Ctrl+Я) without remapping
 * Latin layouts such as AZERTY.
 */
function letterOf(keys: Pick<ShortcutKeys, 'key' | 'code'>): string {
  if (/^[a-z]$/i.test(keys.key)) return keys.key.toLowerCase();
  const physical = /^Key([A-Z])$/.exec(keys.code);
  return physical?.[1]?.toLowerCase() ?? '';
}

/**
 * prd 3.24.1.6: the history command of a key press, or null. Ctrl or ⌘ (+Z / +Shift+Z) both
 * count on every platform; Ctrl+Y (not ⌘+Y) is redo; Alt never matches.
 */
export function historyCommandOf(keys: ShortcutKeys): HistoryCommand | null {
  if (keys.altKey) return null;
  const letter = letterOf(keys);
  if (letter === 'z' && (keys.ctrlKey || keys.metaKey)) return keys.shiftKey ? 'redo' : 'undo';
  if (letter === 'y' && keys.ctrlKey && !keys.metaKey && !keys.shiftKey) return 'redo';
  return null;
}

/** prd 3.24.1.6: the focus is in a text field, where the native text undo wins. */
export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return true;
  return target.isContentEditable;
}

/** prd 3.24.1.6: a dialog, popover, drawer or viewer is open (all render `role="dialog"`). */
export function isOverlayOpen(doc: Document): boolean {
  return doc.querySelector('[role="dialog"], [role="alertdialog"], dialog[open]') !== null;
}

/** Whether the macOS key names (⌘) should be shown; labels only, both modifiers always work. */
export function isMacPlatform(nav: Navigator = navigator): boolean {
  const data = (nav as Navigator & { userAgentData?: { platform?: string } }).userAgentData;
  // `navigator.platform` is deprecated but still the widest-supported hint (Safari, Firefox).
  const platform = data?.platform ?? nav.platform;
  return /mac|iphone|ipad/i.test(platform);
}

/**
 * Calls `run(command)` for an undo / redo shortcut pressed anywhere on the page, unless the focus
 * is in a text field or an overlay is open (see the module doc). Mount once per screen.
 */
export function useUndoShortcuts(run: (command: HistoryCommand) => void): void {
  const runRef = useRef(run);
  useEffect(() => {
    runRef.current = run;
  });
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented) return;
      const command = historyCommandOf(event);
      if (command === null) return;
      if (isEditableTarget(event.target) || isOverlayOpen(document)) return;
      event.preventDefault();
      runRef.current(command);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
    };
  }, []);
}
