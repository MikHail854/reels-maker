import { describe, expect, it, vi } from 'vitest';

import {
  canShareFiles,
  carouselSaveTarget,
  readSaveCapabilities,
  saveAllTarget,
  type ShareNavigator,
} from './saveTarget';

const CAPS = { coarsePointer: false, shareFiles: false, directory: false };

describe('carouselSaveTarget', () => {
  // prd 3.22.7.1: coarse pointer and Web Share with files → two-step share
  it('shares when the pointer is coarse and files can be shared', () => {
    expect(
      carouselSaveTarget({ ...CAPS, coarsePointer: true, shareFiles: true, directory: true }),
    ).toBe('share');
  });

  it('picks a folder when files cannot be shared and the directory picker exists', () => {
    expect(carouselSaveTarget({ ...CAPS, coarsePointer: true, directory: true })).toBe('directory');
  });

  it('picks a folder when the pointer is fine even if files can be shared', () => {
    expect(carouselSaveTarget({ ...CAPS, shareFiles: true, directory: true })).toBe('directory');
  });

  it('downloads a ZIP when neither share nor the directory picker is available', () => {
    expect(carouselSaveTarget({ ...CAPS, coarsePointer: true })).toBe('zip');
  });
});

describe('saveAllTarget', () => {
  // prd 3.22.7.2: «Выбрать папку и сохранить» with showDirectoryPicker, else «Скачать архив»
  it('picks a folder when the directory picker exists', () => {
    expect(saveAllTarget({ directory: true })).toBe('directory');
  });

  it('downloads a ZIP when the directory picker is missing', () => {
    expect(saveAllTarget({ directory: false })).toBe('zip');
  });
});

describe('canShareFiles', () => {
  const files = [new File([], '01.jpg', { type: 'image/jpeg' })];

  it('returns the answer of navigator.canShare for the files', () => {
    const canShare = vi.fn<(data: ShareData) => boolean>(() => true);

    expect(canShareFiles({ canShare }, files)).toBe(true);
    expect(canShare).toHaveBeenCalledWith({ files });
  });

  it('returns false when canShare is missing', () => {
    expect([canShareFiles({}, files), canShareFiles(undefined, files)]).toEqual([false, false]);
  });

  it('returns false when canShare throws', () => {
    const nav: ShareNavigator = {
      canShare: () => {
        throw new TypeError('unsupported');
      },
    };

    expect(canShareFiles(nav, files)).toBe(false);
  });
});

describe('readSaveCapabilities', () => {
  // prd 3.22.7.1: feature detection, never the user agent
  it('reports share when the pointer is coarse and canShare accepts JPEG files', () => {
    const matchMedia = vi.fn((query: string) => ({ matches: query === '(pointer: coarse)' }));
    const canShare = vi.fn<(data: ShareData) => boolean>(() => true);

    const caps = readSaveCapabilities({ matchMedia, navigator: { canShare } });

    expect(caps).toEqual({ coarsePointer: true, shareFiles: true, directory: false });
    expect(canShare.mock.calls[0]?.[0].files?.[0]?.type).toBe('image/jpeg');
  });

  it('does not probe sharing when the pointer is fine', () => {
    const canShare = vi.fn<(data: ShareData) => boolean>(() => true);

    const caps = readSaveCapabilities({
      matchMedia: () => ({ matches: false }),
      navigator: { canShare },
    });

    expect(caps.shareFiles).toBe(false);
    expect(canShare).not.toHaveBeenCalled();
  });

  it('reports nothing when matchMedia and navigator are missing', () => {
    expect(readSaveCapabilities({})).toEqual(CAPS);
  });
});
