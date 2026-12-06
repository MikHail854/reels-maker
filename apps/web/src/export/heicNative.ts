import { detectCapabilities } from '@trip-pack/media-web';

let probe: Promise<boolean> | null = null;

/**
 * Whether the browser decodes HEIC natively (media-web probe on its embedded sample, never the
 * UA), probed once per page. Picks the HEIC decoder path of the export and of the review images.
 * A failed probe counts as "not native" (the libheif fallback decodes HEIC everywhere).
 */
export function heicNativeOnce(): Promise<boolean> {
  probe ??= detectCapabilities().then(
    (c) => c.flags.heicNative,
    () => false,
  );
  return probe;
}
