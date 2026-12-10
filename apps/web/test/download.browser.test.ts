/**
 * The held per-carousel ZIP of «Скачать снова» (prd 3.24.2.2): one object URL used for every
 * download click, revoked (and the blob released) after 60 s or on `release`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { holdDownload, REDOWNLOAD_TTL_MS } from '../src/export/download';

let clicks: Array<{ href: string; download: string }> = [];
let revoke = vi.fn<(url: string) => void>();
let create = vi.fn<(obj: Blob | MediaSource) => string>();

beforeEach(() => {
  vi.useFakeTimers();
  clicks = [];
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    clicks.push({ href: this.href, download: this.download });
  });
  create = vi.fn<(obj: Blob | MediaSource) => string>(() => 'blob:held');
  revoke = vi.fn<(url: string) => void>();
  vi.spyOn(URL, 'createObjectURL').mockImplementation(create);
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(revoke);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('holdDownload', () => {
  it('downloads the same object URL under the file name when download is called twice', () => {
    const held = holdDownload(new Blob(['zip']), '01 a.zip');

    held.download();
    held.download();

    expect(clicks).toEqual([
      { href: 'blob:held', download: '01 a.zip' },
      { href: 'blob:held', download: '01 a.zip' },
    ]);
    expect(create).toHaveBeenCalledTimes(1);
  });

  // prd 3.24.2.2: the object URL is revoked and the blob released after 60 s
  it('revokes the object URL and reports the release when 60 s pass', () => {
    const onReleased = vi.fn<() => void>();
    const held = holdDownload(new Blob(['zip']), '01 a.zip', { onReleased });

    vi.advanceTimersByTime(REDOWNLOAD_TTL_MS - 1);
    expect(revoke).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);

    expect(REDOWNLOAD_TTL_MS).toBe(60_000);
    expect(revoke).toHaveBeenCalledWith('blob:held');
    expect(onReleased).toHaveBeenCalledTimes(1);
    held.download();
    expect(clicks).toEqual([]);
  });

  it('revokes once and starts no download when released early', () => {
    const onReleased = vi.fn<() => void>();
    const held = holdDownload(new Blob(['zip']), '01 a.zip', { onReleased });

    held.release();
    held.release();
    vi.advanceTimersByTime(REDOWNLOAD_TTL_MS);
    held.download();

    expect(revoke).toHaveBeenCalledTimes(1);
    expect(onReleased).toHaveBeenCalledTimes(1);
    expect(clicks).toEqual([]);
  });
});
