# Licences — third-party code and own-work samples

Per-asset notices also live next to the assets (`luts/LICENSES.md`, `geo/ATTRIBUTION.md`).

## libheif-js (HEIC decode, `@trip-pack/media-web`)

| Item              | Value                                                                                                                                                                                                                                                                                                                                           |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Package           | `libheif-js` **1.23.5** (npm), Emscripten build, variant `libheif-wasm/libheif-bundle.mjs` (wasm inlined)                                                                                                                                                                                                                                       |
| Bundled libraries | **libheif 1.23.5** (`heif_get_version()`), **libde265 1.0.15** (`de265_get_version()`); versions read from the shipped wasm on 2026-12-05                                                                                                                                                                                                       |
| Licences          | libheif-js: LGPL-3.0 · libheif: LGPL-3.0 (its sample apps/wrappers MIT, not shipped) · libde265: LGPL-3.0                                                                                                                                                                                                                                       |
| Sources           | https://github.com/catdad-experiments/libheif-js/tree/v1.23.5 · https://github.com/strukturag/libheif/tree/v1.23.5 · https://github.com/strukturag/libde265/tree/v1.0.15                                                                                                                                                                        |
| Licence texts     | `licenses/LGPL-3.0.txt` and `licenses/GPL-3.0.txt` (LGPL-3.0 is a set of additional permissions on top of GPL-3.0, so **both** texts must ship with the app). Copied verbatim from `libheif-js/libheif-wasm/LICENSE` 1.23.5.                                                                                                                    |
| How it is shipped | A separate, lazily loaded chunk executed only inside `heic.worker.ts`, served from our own origin; our code talks to it only through its JS API. To keep the library replaceable (LGPL-3.0 §4), the chunk is **to be served verbatim from a versioned, unhashed URL — decision pending (T20)**; until then the Vite build may minify/rename it. |
| Used for          | HEIC decode where the browser cannot (prd 3.2.4)                                                                                                                                                                                                                                                                                                |

The app's "About / Licences" output must include this entry and both licence texts (app task).

## Own-work media samples

| Asset                                                                         | Where                                             | Source                                                                                                           | Licence |
| ----------------------------------------------------------------------------- | ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ------- |
| HEIC probe sample (64×64, 618 bytes; red/green/blue/white quadrants)          | `packages/media-web/src/heicSample.ts`            | Own work: synthetic pixels encoded with the Windows WIC HEIF encoder (`BitmapEncoder.HeifEncoderId`), 2026-12-05 | CC0-1.0 |
| HEVC test pictures (64×64 red/green/blue/white/quad, 128×96 and 192×144 quad) | `packages/media-web/test/fixtures/hevcStreams.ts` | Own work, same method                                                                                            | CC0-1.0 |
