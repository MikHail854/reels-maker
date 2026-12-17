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

## Inter (UI font, `apps/web`)

| Item | Value |
| --- | --- |
| Font | **Inter 4.1**, variable (`InterVariable.woff2`, weights 100–900, Latin + Cyrillic), from the official release `https://github.com/rsms/inter/releases/download/v4.1/Inter-4.1.zip` (file `web/InterVariable.woff2`, SHA-256 `693b77d4f32ee9b8bfc995589b5fad5e99adf2832738661f5402f9978429a8e3`), downloaded 2026-12-09 |
| Licence | SIL Open Font License 1.1 — `licenses/OFL-1.1-Inter.txt` (verbatim `LICENSE.txt` of the release; Copyright (c) 2016 The Inter Project Authors) |
| How it is shipped | Unmodified, self-hosted at `/fonts/InterVariable.woff2` (`apps/web/public/fonts/`), `@font-face` in `apps/web/src/index.css`; no request to Google Fonts or any third party (prd 3.22.1) |
| Used for | UI typeface (prd 3.22.1); licence text in the shipped licence file |

## ML models (`@trip-pack/analysis-web`, details and hashes in `ml/models.md`)

| Item | Licence | Shipped as |
| --- | --- | --- |
| OpenAI CLIP ViT-B/32 vision tower, int8 ONNX (Xenova export @ `6b7c523`) | MIT ([openai/CLIP](https://github.com/openai/CLIP/blob/main/LICENSE)); model-card caveat "deployed use out of scope" is non-binding — owner decision 2026-12-06: ship in MVP, review before public launch | `/models/clip-b32-openai/vision.quantized.onnx.part0..3` (24 MiB parts, joined by the loader; T22), same-origin, not committed |
| LAION-Aesthetics Predictor V1 linear head (ViT-B/32) | MIT ([LAION-AI/aesthetic-predictor](https://github.com/LAION-AI/aesthetic-predictor/blob/main/LICENSE)) | `ml/aesthetic-head.json` |
| ONNX Runtime Web 1.31.1 | MIT | npm dependency of analysis-web |
| MediaPipe Face Detector, BlazeFace full-range float16 v1 | Apache-2.0 ([model card](https://huggingface.co/litert-community/MediaPipe-FaceDetector-BlazeFace-Full-Range)) | `/models/mediapipe/blaze_face_full_range.tflite`, same-origin, not committed |
| MediaPipe Face Landmarker float16 v1 (`face_landmarker.task`) | Apache-2.0 ([MediaPipe models](https://developers.google.com/edge/mediapipe/solutions/vision/face_landmarker#models)) | `/models/mediapipe/face_landmarker.task`, same-origin, not committed |
| MediaPipe Tasks Vision 1.3.0 (`@mediapipe/tasks-vision`, JS + wasm) | Apache-2.0 | npm dependency of analysis-web; wasm served same-origin under `/models/mediapipe/wasm-1.3.0/` |
| SFace face recognition, OpenCV Zoo `face_recognition_sface_2021dec` fp32 ONNX (HF `opencv/face_recognition_sface` @ `3d70824`, = opencv_zoo @ `eb9f4f2`) | Apache-2.0 ([LICENSE](https://github.com/opencv/opencv_zoo/blob/eb9f4f2d4b79b58e5513b5d25d5f0243a8357bf4/models/face_recognition_sface/LICENSE)); training-data provenance (MS-Celeb-1M-derived) noted in `ml/models.md` for the public-launch review | `/models/sface/face_recognition_sface_2021dec.onnx.part0..1` (24 MiB parts), same-origin, not committed |

The shipped licence file (below) lists the models (incl. SFace), the head and MediaPipe (with its NOTICE).

## Full texts shipped with the app

`apps/web/build/thirdPartyLicenses.ts` emits `/licenses/third-party.txt` (every runtime npm package, transitively, plus the texts below), `/licenses/mediapipe-NOTICE.txt` and `/licenses/onnxruntime-ThirdPartyNotices.txt`. `third-party.txt` starts with the GeoNames, libheif (sources), music and NOTICE references; the About screen shows one line: a link to it and the GeoNames attribution. Texts the packages do not ship are kept in `licenses/`: `MIT-openai-clip.txt`, `MIT-laion-aesthetic.txt`, `MIT-onnxruntime.txt`, `onnxruntime-ThirdPartyNotices.txt` (tag v1.31.1), `Apache-2.0.txt` (OpenCV Zoo SFace `LICENSE`), downloaded verbatim 2026-12-17.

## Music (`apps/web/public/music`)

Four FreePD recordings and eight HoliznaCC0 tracks (Free Music Archive), CC0-1.0, from Clipwright Music v2; sources and SHA-256 per track in `apps/web/src/review/musicCatalog.json` and `fmaCatalog.json`.

## Own-work media samples

| Asset                                                                         | Where                                             | Source                                                                                                           | Licence |
| ----------------------------------------------------------------------------- | ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ------- |
| HEIC probe sample (64×64, 618 bytes; red/green/blue/white quadrants)          | `packages/media-web/src/heicSample.ts`            | Own work: synthetic pixels encoded with the Windows WIC HEIF encoder (`BitmapEncoder.HeifEncoderId`), 2026-12-05 | CC0-1.0 |
| HEVC test pictures (64×64 red/green/blue/white/quad, 128×96 and 192×144 quad) | `packages/media-web/test/fixtures/hevcStreams.ts` | Own work, same method                                                                                            | CC0-1.0 |
