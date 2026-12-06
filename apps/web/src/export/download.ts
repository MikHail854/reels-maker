/**
 * Hands the exported ZIP to the browser's download (prd 2.4): object URL → `<a download>` click →
 * revoke. Nothing is uploaded anywhere.
 */

/**
 * Delay before the object URL is revoked: the click only starts the download, and revoking in the
 * same task can abort it in some browsers.
 */
export const DOWNLOAD_URL_TTL_MS = 10_000;

/** Options of {@link downloadBlob}. */
export type DownloadOptions = {
  /** Called once when the object URL is revoked (timer or early release). */
  readonly onRevoked?: () => void;
};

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
  const url = URL.createObjectURL(blob);
  let revoked = false;
  const revoke = (): void => {
    if (revoked) return;
    revoked = true;
    clearTimeout(timer);
    URL.revokeObjectURL(url);
    options.onRevoked?.();
  };
  const timer = setTimeout(revoke, DOWNLOAD_URL_TTL_MS);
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
  return revoke;
}
