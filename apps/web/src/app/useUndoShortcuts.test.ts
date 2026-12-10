import { describe, expect, it } from 'vitest';

import { historyCommandOf, isMacPlatform, type ShortcutKeys } from './useUndoShortcuts';

/** A key press of `key` (physical `code`) with the given modifiers. */
function press(key: string, code: string, mods: Partial<ShortcutKeys> = {}): ShortcutKeys {
  return { key, code, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...mods };
}

describe('historyCommandOf', () => {
  // prd 3.24.1.6: Ctrl/⌘+Z = undo
  it('returns undo when Ctrl+Z is pressed', () => {
    expect(historyCommandOf(press('z', 'KeyZ', { ctrlKey: true }))).toBe('undo');
  });

  it('returns undo when ⌘+Z is pressed', () => {
    expect(historyCommandOf(press('z', 'KeyZ', { metaKey: true }))).toBe('undo');
  });

  // prd 3.24.1.6: Ctrl/⌘+Shift+Z and Ctrl+Y = redo
  it('returns redo when Ctrl+Shift+Z is pressed', () => {
    expect(historyCommandOf(press('Z', 'KeyZ', { ctrlKey: true, shiftKey: true }))).toBe('redo');
  });

  it('returns redo when ⌘+Shift+Z is pressed', () => {
    expect(historyCommandOf(press('z', 'KeyZ', { metaKey: true, shiftKey: true }))).toBe('redo');
  });

  it('returns redo when Ctrl+Y is pressed', () => {
    expect(historyCommandOf(press('y', 'KeyY', { ctrlKey: true }))).toBe('redo');
  });

  it('returns null when ⌘+Y is pressed', () => {
    expect(historyCommandOf(press('y', 'KeyY', { metaKey: true }))).toBeNull();
  });

  it('returns null when Ctrl+Shift+Y is pressed', () => {
    expect(historyCommandOf(press('Y', 'KeyY', { ctrlKey: true, shiftKey: true }))).toBeNull();
  });

  it('returns null when Z is pressed without a modifier', () => {
    expect(historyCommandOf(press('z', 'KeyZ'))).toBeNull();
    expect(historyCommandOf(press('Z', 'KeyZ', { shiftKey: true }))).toBeNull();
  });

  it('returns null when Alt is held with Ctrl+Z', () => {
    expect(historyCommandOf(press('z', 'KeyZ', { ctrlKey: true, altKey: true }))).toBeNull();
  });

  it('returns null when another letter is pressed with Ctrl', () => {
    expect(historyCommandOf(press('c', 'KeyC', { ctrlKey: true }))).toBeNull();
  });

  it('returns undo when Ctrl+Z is pressed on the Russian layout', () => {
    expect(historyCommandOf(press('я', 'KeyZ', { ctrlKey: true }))).toBe('undo');
  });

  it('returns redo when Ctrl+Y is pressed on the Russian layout', () => {
    expect(historyCommandOf(press('н', 'KeyY', { ctrlKey: true }))).toBe('redo');
  });

  it('follows the typed Latin letter, not the physical key, on a Latin layout', () => {
    // AZERTY: the physical KeyW types «z», KeyZ types «w».
    expect(historyCommandOf(press('z', 'KeyW', { ctrlKey: true }))).toBe('undo');
    expect(historyCommandOf(press('w', 'KeyZ', { ctrlKey: true }))).toBeNull();
  });
});

describe('isMacPlatform', () => {
  function nav(platform: string, uaPlatform?: string): Navigator {
    const data = uaPlatform === undefined ? {} : { userAgentData: { platform: uaPlatform } };
    return { platform, ...data } as unknown as Navigator;
  }

  it('returns true when the platform is a Mac', () => {
    expect(isMacPlatform(nav('MacIntel'))).toBe(true);
  });

  it('returns true when the user agent data names macOS', () => {
    expect(isMacPlatform(nav('', 'macOS'))).toBe(true);
  });

  it('returns false when the platform is Windows or Linux', () => {
    expect(isMacPlatform(nav('Win32'))).toBe(false);
    expect(isMacPlatform(nav('Linux x86_64', 'Linux'))).toBe(false);
  });
});
