/**
 * Hands an exported ZIP to the browser's download (prd 2.4): object URL → `<a download>` click →
 * revoke. Nothing is uploaded anywhere.
 */

/**
 * Delay before the object URL is revoked: the click only starts the download, and revoking in the
 * same task can abort it in some browsers.
 */
export const DOWNLOAD_URL_TTL_MS = 10_000;

/**
 * How long a per-carousel ZIP stays available for «Скачать снова» (prd 3.24.2.2): the automatic
 * download may be blocked because the build outlasted the click's user activation.
 */
export const REDOWNLOAD_TTL_MS = 60_000; // prd 3.24.2.2

/** Options of {@link downloadBlob}. */
export type DownloadOptions = {
  /** Called once when the object URL is revoked (timer or early release). */
  readonly onRevoked?: () => void;
};

/** Clicks a hidden `<a download>` for `url` (starts the browser download). */
function clickDownload(url: string, fileName: string): void {
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.append(anchor);
  try {
    anchor.click();
  } finally {
    anchor.remove();
  }
}

/** An object URL revoked once (after `ttlMs` or by the returned revoke), then `onRevoked`. */
function timedObjectUrl(
  blob: Blob,
  ttlMs: number,
  onRevoked: (() => void) | undefined,
): { readonly url: string; readonly revoke: () => void; readonly live: () => boolean } {
  const url = URL.createObjectURL(blob);
  let revoked = false;
  const revoke = (): void => {
    if (revoked) return;
    revoked = true;
    clearTimeout(timer);
    URL.revokeObjectURL(url);
    onRevoked?.();
  };
  const timer = setTimeout(revoke, ttlMs);
  return { url, revoke, live: () => !revoked };
}

/**
 * Starts the download of `blob` as `fileName` and revokes its object URL after
 * {@link DOWNLOAD_URL_TTL_MS}. Returns the revoke (idempotent) so the caller can release it early
 * (reset, prd 3.13).
 */
export function downloadBlob(
  blob: Blob,
  fileName: string,
  options: DownloadOptions = {},
): () => void {
  const { url, revoke } = timedObjectUrl(blob, DOWNLOAD_URL_TTL_MS, options.onRevoked);
  clickDownload(url, fileName);
  return revoke;
}

/** A downloadable blob kept for {@link REDOWNLOAD_TTL_MS} (prd 3.24.2.2). */
export type HeldDownload = {
  readonly fileName: string;
  /** Starts (again) the download of the held blob; a no-op once released. */
  readonly download: () => void;
  /** Revokes the object URL and drops the blob (idempotent). */
  readonly release: () => void;
};

/** Options of {@link holdDownload}. */
export type HoldOptions = {
  /** Default {@link REDOWNLOAD_TTL_MS}. */
  readonly ttlMs?: number;
  /** Called once when the blob is released (timer or `release`). */
  readonly onReleased?: () => void;
};

/**
 * Keeps `blob` behind one object URL so its download can be started again (prd 3.24.2.2:
 * «Скачать снова»); the URL is revoked and the blob released after `ttlMs` or by `release`.
 * Does not start a download by itself.
 */
export function holdDownload(
  blob: Blob,
  fileName: string,
  options: HoldOptions = {},
): HeldDownload {
  const held = timedObjectUrl(blob, options.ttlMs ?? REDOWNLOAD_TTL_MS, options.onReleased);
  return {
    fileName,
    download: () => {
      if (held.live()) clickDownload(held.url, fileName);
    },
    release: held.revoke,
  };
}
