import { AppError, type LutId } from '@trip-pack/core';

import type { LutUrls } from './protocol';
import type { LutLoader } from './renderSlide';

/** The slice of `fetch` the LUT loader needs (injectable for tests). */
export type LutFetch = (url: URL) => Promise<Response>;

const defaultFetch: LutFetch = (url) => fetch(url);

/**
 * LUT loader over `urls` that fetches same-origin URLs only (`blob:` URLs created by this origin
 * included; `data:` and other opaque-origin URLs are rejected): under COEP a cross-origin LUT would
 * need CORP headers, and no asset may come from another origin. Relative URLs resolve against
 * `baseHref` (the worker script URL by default).
 *
 * The returned loader rejects with `E_INTERNAL` — details `{ lutId, origin }` for a foreign origin
 * (nothing is fetched), `{ lutId, status }` for a non-OK response.
 */
export function createLutLoader(
  urls: LutUrls,
  fetchFn: LutFetch = defaultFetch,
  baseHref: string = self.location.href,
): LutLoader {
  const ownOrigin = new URL(baseHref).origin;
  return async (id: LutId): Promise<string> => {
    const url = new URL(urls[id], baseHref);
    if (url.origin === 'null' || url.origin !== ownOrigin) {
      throw new AppError('E_INTERNAL', 'LUT URL is not same-origin', {
        details: { lutId: id, origin: url.origin },
      });
    }
    const response = await fetchFn(url);
    if (!response.ok) {
      throw new AppError('E_INTERNAL', 'LUT download failed', {
        details: { lutId: id, status: response.status },
      });
    }
    return response.text();
  };
}
