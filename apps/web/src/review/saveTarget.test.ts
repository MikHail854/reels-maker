import { describe, expect, it, vi } from 'vitest';

import {
  canShareFiles,
  carouselSaveTarget,
  readSaveCapabilities,
  type ShareNavigator,
} from './saveTarget';

const CAPS = { coarsePointer: false, shareFiles: false, directory: false };

describe('carouselSaveTarget', () => {
  // prd 3.24.2.1: coarse pointer and Web Share with files → two-step share
  it('shares when the pointer is coarse and files can be shared', () => {
    expect(
      carouselSaveTarget({ ...CAPS, coarsePointer: true, shareFiles: true, directory: true }),
    ).toBe('share');
  });

  // prd 3.24.2.1: otherwise always a ZIP, the folder picker is not used for one carousel
  it('downloads a ZIP when the directory picker exists and files cannot be shared', () => {
    expect(carouselSaveTarget({ ...CAPS, coarsePointer: true, directory: true })).toBe('zip');
  });

  it('downloads a ZIP when the pointer is fine even if files can be shared', () => {
    expect(carouselSaveTarget({ ...CAPS, shareFiles: true, directory: true })).toBe('zip');
  });

  it('downloads a ZIP when neither share nor the directory picker is available', () => {
    expect(carouselSaveTarget(CAPS)).toBe('zip');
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
