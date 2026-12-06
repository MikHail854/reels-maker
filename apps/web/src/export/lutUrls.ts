/**
 * Same-origin URLs of the shipped look LUTs (prd 3.8.7) for the export renderer (T15 note:
 * `@trip-pack/assets/luts/<id>.cube?url`). Vite emits the files as assets; nothing is fetched
 * until the renderer needs a LUT.
 */
import type { LutUrls } from '@trip-pack/render-web';
import cinematicUrl from '@trip-pack/assets/luts/cinematic.cube?url';
import filmUrl from '@trip-pack/assets/luts/film.cube?url';
import warmUrl from '@trip-pack/assets/luts/warm.cube?url';

/** LUT id → URL. */
export const LUT_URLS: LutUrls = { warm: warmUrl, cinematic: cinematicUrl, film: filmUrl };
