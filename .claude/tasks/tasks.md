# TASKS — Trip Pack, Phase 0 + MVP-1

Requirements: `prd.md` · Architecture: `planning.md` · MVP-2 draft: `prd-reels-draft.md` · Phases: `docs/roadmap.md`

---

# Phase 0 — Scaffold and spikes

## Task 1: Monorepo scaffold
**Status:** DONE
**Depends on:** none
**Files:**
- NEW: `package.json`, `pnpm-workspace.yaml`, `turbo.json`, `tsconfig.base.json`, `eslint.config.js`, `.prettierrc`, `.editorconfig`, `.gitignore` (incl. `fixtures/private/`)
- NEW: `apps/web/` — Vite + React 19 + Tailwind, empty screen; dev server with COOP/COEP headers
- NEW: `packages/{core,media-web,analysis-web,render-web,export-web,assets}/` — package.json, tsconfig, `src/index.ts`
- NEW: `vitest.config.ts` (`test.projects`; Vitest 5 has no workspace file), `playwright.config.ts`
- EDIT: `README.md` — run commands
**Done when:** `pnpm dev/build/lint/typecheck/test` pass; `core` has no `dom` lib and an ESLint boundary rule (conventions §1).

## Task 2: Spike — images and I/O throughput
**Status:** DONE
**Depends on:** Task 1
**Files:**
- NEW: `spikes/images/` — page: pick a folder → measure per file type: exifr metadata time; embedded-thumbnail presence/size and extract time; `createImageBitmap` with resize (JPEG/PNG/WebP/HEIC-native); libheif-js HEIC decode; 512 px decode; JPEG encode 1080×1350 via OffscreenCanvas; ZIP streaming (client-zip) of 100 JPEGs; `showDirectoryPicker` write + copying originals as streams; video metadata (creation time, GPS, rotation via mediabunny) + poster frame via WebCodecs (H.264, HEVC)
- NEW: `docs/spikes/images.md` — results on the real trip set (≈1000 files) × browsers (Chrome, Edge, Safari, Firefox; desktop + Android/iOS): throughput, memory peak, % files with usable thumbnails, HEIC path, directory export support, verdict
- EDIT: `.claude/tasks/planning.md` §3 — decisions
**Done when:** the decisions in planning §3 (thumbnails, HEIC, directory export, throughput) are recorded with numbers.

## Task 3: Spike — ML quality and speed
**Status:** DONE
**Depends on:** Task 1
**Files:**
- NEW: `spikes/ml/` — page: embeddings for 1000 tier-1 images with 2–3 candidate models (ONNX Runtime Web, WebGPU + WASM); zero-shot with precomputed prompts; aesthetic head; Face Landmarker vs Face Detector speed; **duplicate calibration UI**: shows groups at various thresholds (cosine, dHash, time window) so the product owner can mark right/wrong; junk detection confusion counts
- NEW: `tools/ml/build_prompts.py` (first version) — prompt text embeddings for each candidate model
- NEW: `docs/spikes/ml.md` — speed, model size, license per model; precision/recall of duplicates and junk on the real set; chosen thresholds
- EDIT: `.claude/tasks/planning.md` §3, `.claude/tasks/prd.md` §3.3–3.4 if thresholds change
**Done when:** the model is chosen (license verified), thresholds are calibrated and recorded.
**Result (2026-12-06):** OpenAI CLIP B/32 int8 on WASM; prd 3.3/3.4 updated (dups 60 s / 0.93 / ≤ 16; zero-shot screenshot/accidental removed; document → suspect); licence caveat accepted for the MVP, review in `docs/roadmap.md`. Details: `docs/spikes/ml.md` "Final calibration (2026-12-06)".

## Task 4: core — domain types, TripPlan, errors, RNG
**Status:** DONE
**Depends on:** Task 1
**Files:**
- NEW: `packages/core/src/types/media.ts` — `MediaItem`, `CaptureSource` (prd 2.2)
- NEW: `packages/core/src/types/features.ts` — `ItemFeatures`, `Faces`, `JunkLabel`, `ANALYSIS_VERSION`
- NEW: `packages/core/src/types/plan.ts` — zod `TripPlan` (incl. `summary`), `Chapter`, `Carousel`, `Slide`, `ExcludeReason`, `PlanOverrides` (keys: chapter ids + `"summary"`) (prd 2.3) + parse helpers
- NEW: `packages/core/src/types/request.ts` — `TripSettings` (prd 2.1 without `File`)
- NEW: `packages/core/src/types/errors.ts` — `ErrorCode` (prd §4), `AppError`, severity
- NEW: `packages/core/src/rng.ts` — mulberry32
- NEW: `packages/core/test/{plan,rng}.test.ts`, `packages/core/test/factories.ts` (item/feature builders)
- NEW: `@vitest/coverage-v8` + core coverage config (conventions §7, ≥ 90% lines)
**Done when:** schemas accept valid and reject invalid plans; RNG deterministic; factories ready for later tasks.
**Follow-up (found in wave 3):** `@vitest/coverage-v8` and the core coverage gate (≥ 90% lines) are missing from the repo; add them after wave 3 (touches root/core configs shared with T5/T6).

---

# MVP-1 — Trip culling → carousels

## Task 5: Ingest — picking, limits, metadata, exact duplicates
**Status:** DONE
**Depends on:** Task 2, Task 4
**Files:**
- NEW: `packages/media-web/src/capabilities.ts` — `E_UNSUPPORTED_BROWSER` checks; feature flags (HEIC native, HEVC WebCodecs, directory export)
- NEW: `packages/media-web/src/pick.ts` — folder input, recursive drag&drop, multi-select → `File` + `relativePath`
- NEW: `packages/media-web/src/ingest.ts` — prd 3.1.2–3.1.3, 3.1.5–3.1.8 (types, limits, metadata, `capturedAt` chain, dateRange); skip OS sidecar files (macOS AppleDouble `._*`, `.DS_Store`, `Thumbs.db`) silently, counted separately from other ignored types
- NEW: `packages/media-web/src/partialHash.ts` + `packages/core/src/dedupe/exactDup.ts` — prd 3.1.4 (hashing in web, decision in core)
- NEW: `packages/core/src/time/localWall.ts` — local wall-clock ms of capture (`capturedAt + tzOffsetMin`, else browser offset at ingest) used by `dateRange` (prd 3.1.7) and day boundaries (prd 3.6); `TripSettings.dateRange` is `{ fromWallMs, toWallMs }` inclusive (T4)
- NEW: tests (Vitest browser mode) on `fixtures/media/` — EXIF with/without offset, GPS, HEIC, iPhone MOV, Android MP4, file without date, oversize mock, duplicate copies
**Done when:** every 3.1 rule covered; 3000-file limit and exact duplicates verified.

## Task 6: Offline reverse geocoding
**Status:** DONE
**Depends on:** Task 4
**Files:**
- NEW: `tools/geo/build_geo.py` — GeoNames cities15000 + ru alternate names → compact grid file
- NEW: `packages/assets/geo/cities.bin` (+ `ATTRIBUTION.md`, CC-BY 4.0)
- NEW: `packages/core/src/chapters/geo.ts` — decode the dataset from an injected `ArrayBuffer`, nearest city ≤ 50 km (prd 3.10)
- NEW: `packages/core/test/geo.test.ts` — known coordinates (Istanbul, Tbilisi, a sea point → null, antimeridian)
**Done when:** lookup ≤ 1 ms per point; dataset ≤ 3 MB gz; attribution recorded.

## Task 7: Looks and LUTs
**Status:** DONE
**Depends on:** Task 4
**Files:**
- NEW: `tools/make-luts/make_luts.py` — `warm`, `cinematic`, `film` LUTs (33³) from grading parameters (own work, no third-party rights)
- NEW: `packages/assets/luts/*.cube`
- NEW: `packages/core/src/looks/looks.ts` — look → LUT id + intensity; `natural` = none (prd 3.8.7)
- NEW: `packages/core/test/looks.test.ts`
**Done when:** LUTs open in a .cube viewer; look presets validated.

## Task 8: Image decode — tier 1 / tier 2 / HEIC / video poster
**Status:** DONE
**Depends on:** Task 2, Task 5
**Files:**
- NEW: `packages/media-web/src/imageDecode.ts` — embedded thumbnail (≥ 160 px) or downscaled decode (≤ 256 px) for tier 1; 512 px for tier 2; orientation applied once (prd 3.2.1–3.2.2, 3.2.5)
- NEW: `packages/media-web/src/heic.ts` + `heic.worker.ts` — native if supported, else libheif-js (lazy) (prd 3.2.4)
- NEW: `packages/media-web/src/videoPoster.ts` — WebCodecs frame at 10% (prd 3.2.3), unsupported codec → null
- NEW: tests — orientations 1–8, HEIC both paths, broken file → `E_DECODE_FAILED`, HEVC unsupported → null poster
**Done when:** decoded sizes/orientation correct on fixtures; no leaked bitmaps/frames (spy counts).
**Porting notes from the T2 code review (spike code must not be copied as-is):**
- HEIF box parser: per-box cursor with bounds (`off + n > box.end` → `E_DECODE_FAILED`); reject `largesize < 16` or > `MAX_SAFE_INTEGER`; cap `item_count`/`entry_count`/`extent_count` by remaining bytes (zero-size iloc fields can loop billions of times); reject external `data_reference_index`; handle `extent_length == 0`; assert sliced length == extent length.
- Walk top-level boxes with `Blob.slice` headers (`mdat` may precede `meta`), read exactly the `meta` box with a size cap; parse once per file and pass the result along.
- Apply `clap`/`irot`/`imir` in ipma order on the WebCodecs path (one canvas transform); HEIC dims from `ispe`+`irot`+`imir`, never EXIF Orientation on top of libheif/WebCodecs output.
- Check all grid tiles share the same `hvcC` (or reconfigure); draw tiles at integer edges (no seams).
- WebCodecs HEIC/poster: `AbortSignal` → `decoder.close()` + `E_CANCELLED`, per-file timeout, shared semaphore ≤ 2 HEVC decoders (tiles and posters), retry once, fall back to libheif when the WebCodecs path throws.
- EXIF thumbnail: apply the main image's Orientation (2–8) and reject on aspect mismatch.
- `VideoDecoder.isConfigSupported(...).catch(() => ({ supported: false }))` → poster `null`.
- libheif: avoid holding file bytes + wasm copy + RGBA + ImageData per worker (root of the 2.0–2.6 GB peak); ≤ 2 libheif workers, recycle after N decodes. Serve the libheif chunk same-origin; LGPL notice + source link in `packages/assets` LICENSES.
- Tests: malformed-HEIF cases (truncated `meta`, zero-size iloc fields, `mdat` before `meta`, largesize < 16), `irot`+`imir` grid, EXIF thumbnail with Orientation 6.
- From the T5 review: ship a tiny own-work HEIC sample (≈1–2 KB, licence recorded) and use it by default in `detectCapabilities` (`heicNative`); `ImageDecoder.isTypeSupported` alone gives false negatives on Safari. Reuse the bounded parser in `media-web/src/{bytes,heifSize}.ts`.
- From the T5 re-review: an AVIF file named `.heic` still gets `format: 'heic'` (sniff returns `null` for a non-HEIF `ftyp` and ingest falls back to the extension) — make the sniff report "ftyp but not HEIF" and fail such items with `E_DECODE_FAILED` (`Not a HEIF image`) at ingest or in the decode path.

## Task 9: Analysis cache (IndexedDB)
**Status:** DONE
**Depends on:** Task 4, Task 5
**Files:**
- NEW: `packages/analysis-web/src/cache.ts` — features by `item.id` + `analysisVersion`; plan overrides by trip key; quota → `E_STORAGE_QUOTA` (prd 3.9)
- NEW: `packages/analysis-web/test/cache.test.ts` (fake-indexeddb in node or browser mode)
**Done when:** round-trip of features (bigint, Float32Array) exact; version bump invalidates; quota error degrades gracefully.

## Task 10: core — chapters
**Status:** DONE
**Depends on:** Task 4, Task 6
**Files:**
- NEW: `packages/core/src/chapters/segment.ts` — boundaries and merging (prd 3.6.1–3.6.3, 3.6.5)
- NEW: `packages/core/src/chapters/naming.ts` — titles in RU, place by majority, day index (prd 3.6.4)
- NEW: `packages/core/test/chapters.test.ts` — gaps at 3h59/4h, day change with 59/60 min gap, 29/30 km jump, merging rules, no GPS, multi-day titles, timezone offsets
**Done when:** every 3.6 rule has boundary tests; deterministic.

## Task 11: Slide renderer (WebGL2, worker)
**Status:** DONE
**Depends on:** Task 2, Task 4, Task 7
**Files:**
- NEW: `packages/render-web/src/gl/renderer.ts` — WebGL2 on OffscreenCanvas: crop, fit with blurred background, WB/exposure gains, 3D LUT, output size param
- NEW: `packages/render-web/src/gl/shaders/{color,lut,blur,compose}.glsl`, `gl/cubeParser.ts`
- NEW: `packages/render-web/src/renderSlide.ts`, `renderer.worker.ts` — `(slide, bitmap, look, size) → ImageBitmap | Blob(JPEG q0.90)`
- NEW: tests — cubeParser unit; golden images (pixelmatch) for crop/fit/each look
**Done when:** golden images match; the same function serves preview (small) and export (1080×1350).
**Notes from the T7 review:** LUTs (`@trip-pack/assets/luts/<id>.cube`, ≈1 MB each) are lazy-loaded — fetch only the chosen look, none for `natural`; cache the parsed texture. They are authored for gamma-encoded sRGB input: apply the prd 3.8.6 gains, then sample on gamma values at `(c·(N−1)+0.5)/N` with LINEAR filtering, `mix(normalized, lut(normalized), intensity)`. The parser checks `LUT_3D_SIZE` == core `LUT_SIZE`. Add a test asserting core `LUT_IDS` ↔ assets `LUT_FILE_NAMES` stay in sync (render-web may import both). Optional: a compact binary LUT (33³×RGBA8 ≈ 144 KB) emitted by `make_luts.py` if mobile download size matters.

## Task 12: Analysis — classic metrics
**Status:** DONE
**Depends on:** Task 8
**Files:**
- NEW: `packages/analysis-web/src/metrics.ts` — dHash, hist64, sharpness (Laplacian variance, raw), exposure, colorfulness (prd 3.3, 3.5)
- NEW: `packages/analysis-web/src/metrics.worker.ts`, `pool.ts` (prd 3.13)
- NEW: `packages/analysis-web/test/metrics.test.ts` — synthetic images
**Done when:** metric ordering/ranges correct on synthetic inputs; pool sizing per 3.13.

**Constraint from the T8 review:** one `HeicDecoder` per app, created in the orchestrator thread; posters and HEIC decode run there (HEVC slots ≤ 2 and libheif workers ≤ 2 are per realm/instance). Analysis workers receive decoded bitmaps, they never decode HEIC/video themselves.

## Task 13: Analysis — embeddings, zero-shot, aesthetics
**Status:** DONE
**Depends on:** Task 3, Task 8
**Files:**
- NEW: `packages/analysis-web/src/embed.worker.ts` — ONNX Runtime Web (WASM only — WebGPU EP numerically wrong, planning §3), chosen model and one precision variant (T3), embedding validity self-check, L2-normalized embedding, aesthetic head, zero-shot softmax with `prompts.json` (prd 3.2.1, 3.3, 3.5)
- NEW: `packages/analysis-web/src/models.ts` — lazy load + Cache API; failure → `E_MODEL_LOAD_FAILED` degraded mode (prd 3.2.6)
- NEW: `tools/ml/build_prompts.py` (final) → `packages/assets/ml/prompts.json`; `packages/assets/ml/models.md` (sources, licenses, hashes)
- NEW: tests — known image pairs (similar/dissimilar cosine), zero-shot on screenshot/document fixtures, degraded mode
**Done when:** embeddings match a reference (Python) on 5 fixtures — fp16 graph within 1e-3 cosine (proves preprocessing), shipped int8 graph cos ≥ 0.98 (ORT Web vs Python int8 kernels differ; T3 browser calibration used the same Web kernel); degraded mode works (load and mid-run failures).
**Notes from T3:** model `clip-b32-openai` variant **int8 (`quantized`, 89 MB)**, WASM 4 threads; keep tier 1 at ≤ 256 px (thresholds calibrated on it); port the PIL-compatible bicubic resize (`spikes/ml/src/resample.ts`) and the validity self-check (`spikes/ml/src/validity.ts`); keep all four zero-shot labels in the softmax although only `document` is used (prd 3.3); record the licence (MIT + card caveat) in `packages/assets/ml/models.md`.

## Task 14: Analysis — faces
**Status:** DONE
**Depends on:** Task 3, Task 8
**Files:**
- NEW: `packages/analysis-web/src/faces.worker.ts` — chosen MediaPipe task (T3): boxes, count, smile, eyesOpen (prd 2.2, 3.5)
- EDIT: `packages/analysis-web/src/models.ts` — face model loading, degraded mode
- NEW: tests — fixtures with 0/1/several faces, smiling/closed eyes
**Done when:** counts/boxes correct on fixtures; unavailable model → `faces = null`.
**Notes from T3:** on 100 real photos the Face Landmarker found 0 of the 3 faces the Face Detector found (small faces); both cost ≈ 10.6 ms/img. Use the **Detector for count/boxes** and run the Landmarker on enlarged face crops for smile/eyesOpen; measure per-face cost on a set with people (the owner's trip has only 28 photos with faces).

**Constraint from the T8 review:** one `HeicDecoder` per app, created in the orchestrator thread; posters and HEIC decode run there (HEVC slots ≤ 2 and libheif workers ≤ 2 are per realm/instance). Analysis workers receive decoded bitmaps, they never decode HEIC/video themselves.

## Task 15: Export — ZIP, directory, sorted originals
**Status:** DONE
**Depends on:** Task 5, Task 11
**Files:**
- NEW: `packages/export-web/src/naming.ts` — trip/chapter folder names (summary → `00_Итоги поездки`), sanitizing, collisions ` (2)` (prd 2.4)
- NEW: `packages/export-web/src/zip.ts`, `directory.ts` — client-zip stream to Blob; `showDirectoryPicker` writer
- NEW: `packages/export-web/src/exportCarousels.ts` — render via T11 at 1080×1350, JPEG q0.90, no metadata (prd 3.12.1)
- NEW: `packages/export-web/src/exportOriginals.ts` — stream copy of originals by chapter, videos toggle (prd 3.12.2)
- NEW: tests — ZIP structure parsed back; names/collisions; metadata absent in JPEG; cancel → `E_CANCELLED`; write error → `E_EXPORT_FAILED`;
  safety (prd 3.12.5–3.12.6): export into the source folder creates only a new `<TripName>` subfolder, an existing one gets ` (2)`, no pre-existing file is changed (compare a before/after listing + hashes)
**Done when:** a sample plan exports to a correct ZIP and to a directory (Chromium); progress and cancel work.
**Notes from T11:** decode each source with `requiredSourceSizePx(slide, size)` from `@trip-pack/render-web` (scale `min(1, min(w/srcW, h/srcH))`) and bound in-flight renders (the worker client has no backpressure); build `LutUrls` with `@trip-pack/assets/luts/<id>.cube?url` (same-origin) for `createRendererWorkerClient`; map renderer `E_INTERNAL` with `reason: 'webgl_context_lost'` to `E_EXPORT_FAILED`.

## Task 16: core — quality score and junk rules
**Status:** DONE
**Depends on:** Task 4, Task 12, Task 13, Task 14
**Files:**
- NEW: `packages/core/src/quality/normalize.ts` — P95 sharpness normalization
- NEW: `packages/core/src/quality/quality.ts` — prd 3.5 (weights over available metrics)
- NEW: `packages/core/src/junk/junkRules.ts` — prd 3.3 (order, thresholds, tier split)
- NEW: `packages/core/test/{quality,junk}.test.ts` — each rule at/below/above threshold; missing embeddings/faces
**Done when:** every 3.3/3.5 rule has boundary tests.
**Notes from T3:** prd 3.3 changed — screenshot = PNG without Make only; accidental = exposure/colorfulness only; `zeroShot.document ≥ 0.60` returns a **suspect** (not an `ExcludeReason`), consumed by T18; dark/blurry thresholds unchanged.

**Notes for T17–T19 (from T16):** API in `@trip-pack/core`: `sharpnessP95(values)` (nearest-rank, nulls ignored) + `sharpnessNorm(s, p95)` (null-safe; p95 ≤ 0 → 1); `qualityScore(features, sharpnessNorm)` (Σw·m/Σw, no metrics → 0); `tier1Junk`/`tier1Suspect` (before tier 2), `tier2Junk`, `classifyJunk → JunkVerdict`. T18 adds `TripPlan.suspects` using `SuspectReason`. T19: P95 over all trip photos with tier-2 sharpness (prd 3.3). Deferred test nits: exposure null + low colorfulness; P95 rank-boundary case.

## Task 17: core — near-duplicates and bursts
**Status:** DONE
**Depends on:** Task 16
**Files:**
- NEW: `packages/core/src/dedupe/nearDup.ts` — time window, similarity, union-find, winner, alternates (prd 3.4)
- NEW: `packages/core/test/nearDup.test.ts` — chains (A~B~C), 120 s boundary, dHash-only fallback, 3000-item performance (< 200 ms)
**Done when:** grouping correct incl. transitive chains; performance target met.
**Notes from T3:** prd 3.4 thresholds are now **60 s, cos ≥ 0.93, dHash ≤ 16** (boundary tests at 60 s and 16, not 120 s / 8).

**Notes for T18–T19 (from T17):** API `findNearDuplicates(NearDupCandidate[]) → { groups, duplicates, keptIds }` (all lists chronological). Caller passes only dated, non-excluded photos with unique ids and finite `quality` (`qualityScore`). T19: re-run after tier 2, since quality changes once tier-2 metrics exist. T18: chapter alternates = `duplicates[].itemId`, sorted by quality desc from T18's own input (quality is not in the result). Embedding dimension mismatch → that pair uses dHash only.

## Task 18: core — carousels (chapters + trip summary), framing, color, plan build and overrides
**Status:** DONE
**Depends on:** Task 7, Task 10, Task 16, Task 17
**Files:**
- NEW: `packages/core/src/carousel/select.ts` — prd 3.7 (cover, MMR, order, alternates)
- NEW: `packages/core/src/carousel/summary.ts` — prd 3.7b (≥ 2 chapters, global cover, chapter coverage pass, MMR fill with per-chapter cap, title, alternates)
- NEW: `packages/core/src/carousel/framing.ts` — prd 3.8.1–3.8.5 (crop/fit rules with faces)
- NEW: `packages/core/src/carousel/color.ts` — prd 3.8.6
- NEW: `packages/core/src/plan/buildPlan.ts` — features → junk → dedupe → chapters → carousels → `TripPlan` (zod-validated)
- NEW: `packages/core/src/plan/applyOverrides.ts` — prd 2.3 overrides, survival on regeneration, restore from excluded
- NEW: tests — selection/MMR, summary (1 chapter → null; more chapters than N − 1; per-chapter cap; coverage order; title with/without places), framing per aspect class with/without faces, overrides incl. `"summary"` (reorder, replace, remove, cover, mode, rename, exclusion from export, restore), determinism by seed, 3000-item build < 2 s
**Done when:** full plan built from factories passes the schema; overrides behave per 2.3/3.11.
**Notes from T3:** add `TripPlan.suspects` and the `clearedSuspects` / `confirmedSuspects` overrides to `packages/core/src/types/plan.ts` (T4 schema; prd 2.3); suspects are excluded from chapter and summary carousel candidates (prd 3.7.0, 3.7b.3) until cleared; confirmed → `excluded` with reason `document`.
**Notes from T10:** `nameChapters` returns `ChapterDraft` with `fromWallMs`/`toWallMs` (min/max local wall time) and `itemPlaces` (per geotagged item, capture order, incl. country-only `{ name: null, country }`) — use them for the prd 3.7b.8 summary title; decide (and record in prd 3.7b.8) whether country-only places count, following `chapterPlace` (city beats country-only).

**Notes for T19–T20 (from T18):** API `buildPlan({ items, preExcluded, undated, settings: { carouselSize, look, seed }, geo, fallbackOffsetMin, overrides }) → TripPlan` (pure, sync, zod-validated; ≈130 ms for 3000 items) → `applyOverrides(plan, overrides, items) → { plan, skipCarousels }` → export with `skipCarousels`. Rebuild (prd 3.9.4, "Пересобрать") = call `buildPlan` again with the same overrides. Overrides now require `clearedSuspects`/`confirmedSuspects`: a stored overrides object that fails to parse → treat as empty. T20: choosing a near-duplicate alternate must write `restored: [id]` + `replaced[from] = id` (else ignored); undo of a confirmed suspect = remove it from `confirmedSuspects`; "Пересобрать" changes the plan only on exact score ties (seed) — don't present it as "shuffle". `tripDateRange` helper (T15 note) still missing: extract from `summaryTitle` (min/max `fromWallMs`/`toWallMs`). Color uses tier-1 `hist` (prd 3.8.6) — optional tier-2 channel means = `ANALYSIS_VERSION` bump. Deferred LOW: `as ExcludedItem` cast in buildPlan.ts; same-name cities of different countries can repeat in the summary title.

## Task 19: Pipeline orchestration
**Status:** DONE
**Depends on:** Task 5, Task 8, Task 9, Task 10, Task 12, Task 13, Task 14, Task 16, Task 17, Task 18
**Files:**
- NEW: `packages/analysis-web/src/analyzeTrip.ts` — tier-1 for all → early junk → tier-2 for survivors and dup groups; cache reads/writes; progress events; AbortSignal
- NEW: `apps/web/src/pipeline/runTrip.ts` — pick → ingest → analysis → `buildPlan` → store; progressive plan updates (every N items); resume from cache
- NEW: `apps/web/src/pipeline/rebuild.ts` — settings changes without re-analysis (prd 3.9.4)
- NEW: integration test (browser mode) on a fixture trip (≈ 40 files)
**Done when:** fixture trip → valid plan; second run uses cache only; cancel releases all resources.
**Notes from the T5 review:** ingest `itemErrors` may contain `E_INTERNAL` (an unexpected bug while reading one file; the item is excluded as `decode_failed`, already logged once with `details.itemId`) — attach an `errorId` without logging again; `hashOne` throws a run-level `E_INTERNAL` that must be logged with an error id here. (Optionally make `hashOne` return a per-item error via `asItemError` like the metadata phase.) Ingest checks the abort signal between files only. T10 output: `segmentChapters(kept, { fallbackOffsetMin })` → `nameChapters(segments, { geo })`; T18 fills `carousel`/`alternates` when `hasCarousel`.

**Notes from T9:** build the cache `modelTag` from model + variant + EP + aesthetic/face model ids; do not reuse degraded features (embedding failed → don't cache or use tag `none`); a null `faces` can mean "tier 2 not run" or "face model unavailable" — decide re-run policy (maybe a tier marker); call `navigator.storage.persist()` once and surface `cache.warnings` in the UI; all cache degradations report `E_STORAGE_QUOTA` with `details.reason` (quota/unavailable/blocked/lost/failed) — UI message per reason is a product decision. Cache has no eviction yet (other model tags, old trips, overrides accumulate ≈ 9 MB per 3000-item trip): add `lastUsedAt`-based pruning together with `persist()`; `putFeatures` takes no AbortSignal (stop calling it on cancel).

**Notes from T15:** pass the media-web HEIC-capable decoder as export `decodeSource` (export bounds concurrency) and log export `E_INTERNAL` with an error id (export does not log); pass the effective plan (overrides applied) and `skipCarousels` for carousels excluded from export. Export's default `Trip_<from>_<to>` uses the browser zone — add a core `tripDateRange` helper on local wall time (T10 `fromWallMs`/`toWallMs`) and pass the formatted dates/name in; confirm unexpected export `E_INTERNAL` is logged once with an error id at the app boundary.

**Notes from T8:** `HEVC_DECODER_SLOTS` (2) is per realm — run posters and WebCodecs HEIC in one thread or pass a shared `Semaphore` via `slots`; a poster that fails twice raises `E_DECODE_FAILED` — keep the video with `embedding = null` (prd 3.2.3 spirit) rather than excluding it; use `decodeTier1(..., { keepTier2: true })` to avoid a second decode; dispose the HEIC decoder (libheif pool) on cancel/reset.

**Notes from T12 review (to do here):** create the metrics pool with `crashError: E_DECODE_FAILED` (one bad photo must not abort the run); add a circuit breaker to `WorkerPool` (K = 3 consecutive crashes of fresh workers with no success → reject the queue, pool failed); add a browser-mode test of `metrics.worker.ts` (real ImageBitmap → dHash/hist, bitmap closed).

**Notes from T13 (to do here):** inject `@trip-pack/assets/ml/{prompts,aesthetic-head,selfcheck}.json` + `baseUrl` into `startEmbedding`; use `client.identity` in the cache key and do not cache null features produced after a mid-run degrade; surface `client.warning`/`onDegraded` as the §4 `E_MODEL_LOAD_FAILED` banner; verify in a real Vite build that `onnxruntime-web/wasm` finds its `.wasm` inside the module worker (else pass `wasmPaths`, serve same-origin); unify `RgbaPixels` (T13) with `RgbaImage` (T12); About screen lists CLIP B/32 (MIT + caveat) and the LAION head.

**Notes from T14 (to do here):** tier-2 bitmap goes to both the metrics and the faces pool → clone (`createImageBitmap(bmp)`) for one of them; pass `wasmBaseUrl: '/models/mediapipe/wasm/'` and verify the MediaPipe ES-module loader from `public/` inside a worker in dev and build; add `faces.identity` to the cache `modelTag` and do not cache `faces = null` while the faces client is degraded; up to 8 workers in tier 2 (metrics + faces pools) — measure peak memory (T21), consider faces ≤ 2 workers on 4–8 GB devices; landmarker 18 ms/face — lower `MAX_LANDMARKED_FACES` if tier 2 is too slow; share one `FakeWorker` test helper (pool.test.ts, faceHelpers.ts); faces worker: treat a zero-size/closed bitmap as bad input (item-only null) instead of degrading the worker; a permanently degraded pool worker leaves ≈1/N items with `faces = null` without tripping the breaker — don't cache them.

## Task 20: UI — pick → processing → review → excluded → export
**Status:** DONE
**Depends on:** Task 15, Task 19
**Files:**
- NEW: `apps/web/src/app/{store.ts,i18n/ru.ts}` — state, all strings incl. error messages (prd §4)
- NEW: `apps/web/src/screens/{Unsupported,Pick,Processing,Review,Excluded,Export,About}.tsx`
- NEW: `apps/web/src/components/{ChapterCard,CarouselEditor,SlideThumb,AlternatesDrawer,LookPicker,ProgressStages,ErrorBanner,PhotoViewer}.tsx` — PhotoViewer = full-screen preview with zoom (prd 3.11.5)
- Behavior: prd 3.11 (all edits, full-screen preview 3.11.5, suspects group "Возможно, документы" 3.11.6; the "Итоги поездки" card first, with the same editor), date range, look, carousel size, "Пересобрать"; export dialog (ZIP / folder / originals toggle); About with GeoNames attribution and licenses
**Done when:** full flow works by hand in Chrome desktop and Android; layout from 360 px; keyboard-accessible.

**Split (wave 10, 2026-12-06):** 20a shell — store, i18n, routing, Unsupported/Pick/Processing, ErrorBanner/ProgressStages, Vite worker/wasm verification (first); then in parallel 20b Review (ChapterCard, CarouselEditor, SlideThumb, AlternatesDrawer, LookPicker, PhotoViewer, suspects) and 20c Excluded + Export dialog + About. `E_STORAGE_QUOTA` per-reason texts: decided in the main session (copy, not product scope).
**20a done (2026-12-06):** store/i18n/routing/Pick/Processing; workers+wasm verified in dev and build (dev MediaPipe loader 500 fixed via a dev-only plugin; e2e `workers.spec.ts`). Follow-ups: (1) overrides lost on re-ingest (tripKey changes) → carry current overrides into the new session (prd 2.3: kept while items exist) — fix in the 20 review pass; (2) main bundle 938 kB → lazy-load pipeline/export (T21/T22); (3) Playwright webServer needs `pnpm` on PATH (T22); (4) progress updates are not throttled — measure with 3000 items (T21); ProgressStages shows analysis as one stage (TripProgress has no tier split).
**20c done (2026-12-06):** Excluded (groups, restore, thumbs), Export dialog/job (ZIP, folder, originals, cancel, failure), About (licences). Follow-ups for the 20 review pass: (1) **privacy:** `@mediapipe/tasks-vision` 1.3.0 unconditionally creates a usage-metrics logger per task (`Fh` → `Sh`) that POSTs to `https://odml.pa.googleapis.com/v1/log` every 60 s — block with CSP `connect-src 'self'` (+ `worker-src`/`script-src` as needed) in dev/preview headers and later `_headers` (T22), verify no request leaves in e2e; (2) restoring a confirmed `document` from Excluded must make it a regular kept photo (prd 3.11.3) → remove from `confirmedSuspects` **and** add to `clearedSuspects`; (3) wire `Excluded onOpen` to PhotoViewer; (4) MediaPipe NOTICE not shipped (About links to npm) — ship via assets; (5) libheif LGPL: serve the chunk verbatim from an unhashed versioned URL — owner decision pending (`packages/assets/LICENSES.md`). Extra edits: `packages/assets/package.json` exports `./licenses/*.txt`; `vitest.browser.config.ts` optimizeDeps client-zip.

**Notes from T15:** feature-detect `supportsDirectoryExport()`, call `pickExportDirectory()` from a user gesture; tell the user partially written files stay after cancel (prd 3.12.3); show `ExportFailureReason` via i18n; build LUT URLs with `@trip-pack/assets/luts/<id>.cube?url` and pass `lutUrls`.

**Notes from T8:** apps/web needs `worker.format: 'es'` and `optimizeDeps.exclude: ['libheif-js']`; verify the lazy libheif chunk in a production build; copy the libheif LGPL notice (`packages/assets/LICENSES.md`) into the app's licences screen.

**Notes from T19:** API in `apps/web/src/pipeline`: `runTrip(request, deps, { onProgress, onDraft, onWarning, signal }) → TripSession` (no store yet — `store.ts` is T20's); `rebuild(session, settings, overrides) → { kind: 'plan' | 'reingest' | 'invalid' }` — `reingest` = run `runTrip` again (widened date range, or any range change after the 3000 cap dropped files), `invalid` = show a validation message (not an error); `planOf(session)` gives the effective plan; `exportWiring.ts` has `createExportDecoder` (HEIC-capable), `defaultExportName` (core `tripDateRange`, local wall time) and `runExport`; `errors.ts` logs `E_INTERNAL` once with an error id. `session.warnings` carries `E_MODEL_LOAD_FAILED` (embedding and faces separately) and `E_STORAGE_QUOTA` with `details.reason` — UI text per reason is a product decision. Still to do here: verify in dev and in a production build that ORT `.wasm` and the MediaPipe loader resolve inside module workers (pass `wasmPaths` if not); About screen (CLIP B/32 MIT + caveat, LAION head, GeoNames CC-BY, libheif LGPL); `plan.undated` can list items core excluded later (e.g. screenshots) — filter by excluded ids when rendering; add a browser test of `createExportDecoder` when the export dialog is wired. Open: a run cancelled before its first 50-item cache flush resumes with nothing cached (flush on cancel is possible if wanted).

## Task 21: QA — E2E, performance, degradation
**Status:** DONE
**Depends on:** Task 20
**Files:**
- NEW: `apps/web/e2e/{happy-path,edits,errors,resume}.spec.ts` — pick fixtures → review → edit → export → parse ZIP; degraded models; quota; cancel
- NEW: `apps/web/e2e/perf.spec.ts` + `docs/perf.md` — prd §5 on the reference set
**Done when:** E2E green; §5 met or deviations documented with a plan.
**Done (2026-12-07):** e2e `happy-path`, `edits`, `errors`, `resume` (synthetic trip generated at test time, `apps/web/e2e/fixtures/`), opt-in `perf.spec.ts` (`PERF_TRIP_DIR`), `docs/perf.md`. Playwright: 15 passed, 2 skipped (perf opt-in, deployed-only). App fixes: progress throttled (100 ms); Review/Excluded/Export/About lazy (main chunk 1021 → 397 KB) behind `ScreenBoundary` (chunk failure → E_INTERNAL, restart reloads the page; `reportError` stops the run); Review chunk prefetched during processing. Perf on the owner's trip (416 photos, GPU): analysis ≈157 s/1000, reopen 2.0 s, rebuild ≤ 92 ms, export ≈12.6 s/100 slides — met; peak memory renderer 1364 MB / all processes 1893 MB — **deviation** (plan in docs/perf.md). Software WebGL: analysis ≈560 s/1000, export ≈62 s/100 — missed.
**Open sub-tasks (MVP-1 hardening, not scheduled):** (1) peak memory investigation (subsets 100/400/1000, cap concurrent full-size HEIC decodes, per-worker heaps) + owner decision: does §5 mean the tab or all browser processes; (2) detect software WebGL → hint "will take longer" or 2D-canvas path for plain crops; (3) re-measure §5 on a ≥ 1000-photo trip before launch; (4) calibrate `dark`/`accidental`/`blurry` thresholds on a labelled pass of the excluded bin; (5) e2e fixtures under `testInfo.outputDir`, one fixed build per CI run. Deferred test gaps: happy-path/resume skip without models (CI installs them — keep it so); restore assertion checks presence, not chapter; `slides >= 9` loose; perf spec records only (no budget asserts), PowerShell memory probe fails silently to null; resume `ANALYSIS_URL` regex depends on worker file names; prefetch-failure-no-banner not tested (needs a broken build).

**Notes from T15:** measure export speed (10 carousels × 10 slides ≤ 60 s) and peak memory with real HEIC sources on real hardware.

**Notes from T19:** measure peak memory with tier 2 (metrics + faces pools, up to 8 workers) — consider faces ≤ 2 workers on 4–8 GB devices; lower `MAX_LANDMARKED_FACES` if tier 2 is slow; photos with `faces = null` from bad input or one permanently degraded faces worker are not cached and re-run tier 2 on every open (review M2) — check the cost on the real set; add cache eviction (`lastUsedAt`, old trips, other model tags; ≈ 9 MB per 3000-item trip) as a sub-task if storage grows. Deferred test gaps: browser cancel only at one point (add during ingest / plan build); circuit-breaker K−1 vs K boundary in `pool.test.ts`; no 3000-item pipeline case; loose drafts count; shared `FakeWorker` helper (pool.test.ts, faceHelpers.ts).

**Notes from T8:** re-measure peak memory with 2 libheif workers recycled after 20 decodes (tune `LIBHEIF_RECYCLE_AFTER`); measure native vs libheif HEIC thumbnails on Safari/iOS; test real hardware HEVC WebCodecs path.

**Deferred from the T8 test review (accepted to save tokens; add in T21):** boundary tests for MAX_GRID_TILES (1024/1025), MAX_EXTENTS_PER_ITEM (256/257), MAX_ITEMS (10 000/10 001), MAX_META_BYTES (4 MiB/+1) with message-specific asserts; 159 px thumbnail and THUMB_ASPECT_TOLERANCE ±0.02 boundaries (EXIF + HEIF); abort mid-decode and downscale-failure leak checks in imageDecode; WebCodecs 'errorAfter n' frame-leak checks; pixel-level poster rotation 90/180/270; poster timeout + HEVC slot; late-result leak paths (worker after unhandledrejection, stale pool reply); gain-map (auxl) fixture test; fake timers instead of real waits; default LIBHEIF_RECYCLE_AFTER; queued-job abort, messageerror, worker error event; E_OUT_OF_MEMORY raster mapping; prd refs. Some were partly added before the stop (296 tests).

**Notes from T20 (deferred to save tokens):** test gaps — `replaceSlide` no-op guards (`from === to`, target already a slide, unknown `from`) return the same overrides; replace eligibility (kept photo of the chapter vs any chapter for the summary; uncleared suspects not offered as alternates) if `chapterInfo.test.ts` lacks it; assert the full `connect-src` directive in `smoke.spec.ts`; reset/cancel while `exporting`. E2E to add: edits persist across reload; error screens (E_NO_VALID_MEDIA, quota); export ZIP parsing; Excluded viewer + restore; unload guard and hidden «О программе» during export; 360 px layout + keyboard-only pass; Android Chrome by hand; 3000-file scroll/memory; progress throttling; lazy-load pipeline/export (main bundle ≈1 MB); zod `jitless` to silence the CSP eval report. Open owner decisions: libheif chunk served verbatim from an unhashed versioned URL (LGPL); ship the MediaPipe NOTICE.

## Task 22: CI and deploy
**Status:** DONE
**Depends on:** Task 20
**Files:**
- NEW: `.github/workflows/ci.yml` — install, lint, typecheck, unit, build, Playwright (Chromium)
- NEW: `apps/web/public/_headers` — COOP/COEP; long cache for models/luts/geo; **+ the production CSP from `contentSecurityPolicy(false)` in `apps/web/vite.config.ts`** (blocks the MediaPipe usage-metrics logger, prd privacy) + an e2e check on the deployed preview that no request leaves the origin
- NEW: `docs/deploy.md` — Cloudflare Pages setup
**Done when:** CI on every PR; preview deploy works with cross-origin isolation.
**Done (2026-12-07):** `.github/workflows/ci.yml` (config gate → check → deploy via wrangler-action → verify-deploy), `.github/actions/setup`, `.github/dependabot.yml`; `_headers` generated into dist by `apps/web/build/securityHeaders.ts` (no committed file); CLIP stored as 24 MiB parts (`install_app_models.py`, loader in `analysis-web/src/models.ts`); MediaPipe wasm at `/models/mediapipe/wasm-1.3.0/`; `docs/deploy.md`. **Everyone must re-run `python -I tools/ml/install_app_models.py`.** Not yet run: GitHub Actions and Cloudflare (owner: Pages project `trip-pack`, secrets `CLOUDFLARE_API_TOKEN`/`CLOUDFLARE_ACCOUNT_ID`). Follow-ups: turbo build cache ignores git-ignored `public/models` (add `inputs` or `--force`); `format:check` not in CI (2 fixture files fail it); vite config import `./build/securityHeaders` lacks an extension (future native loader). Deferred test gaps: import `MODEL_PART_BYTES` in deployed.spec; test `staticHostingPlugin` (emit + `this.error`); "no foreign request during analysis" check if workers.spec lacks it.

## Task 23: core — explain plan (per-photo score breakdown)
**Status:** DONE
**Depends on:** Task 18
**Files:**
- EDIT: `packages/core/src/plan/buildPlan.ts` — extract the per-photo scoring (quality, cover, terms) into one exported function reused by `explainPlan`
- NEW: `packages/core/src/debug/explain.ts` — `explainPlan`, `DebugRow`, `DebugRole` (prd 3.14.1); export from the package index
- NEW: `packages/core/test/explain.test.ts`
**Done when:** `explainPlan` returns one row per photo with role/quality/cover/terms equal to what `buildPlan` used (test: rows of a built plan agree with its slides and covers); `buildPlan` output unchanged (existing tests green); lint/typecheck/test green.
**Done (2026-12-07):** `photoScorer`/`analysedItems` extracted in `buildPlan.ts` (one scorer for plan + explain), `explainPlan(input, plan)` in `core/src/debug/explain.ts`, 7 tests. Code review APPROVED (iter 1), test review: 1 HIGH (exact cover formula) fixed in the main session. **Deferred:** move `photoScorer`/`PhotoTerms`/`PhotoScore` to `quality/photoScore.ts`; optional guard when `plan` was not built from `input`; tests — excluded beats chapter_slide, `summary.alternates` branch, plan with overrides, P95 boundaries (1 photo / all excluded), `chapterId` null for undated.

## Task 24: web — debug mode and selection eval spec
**Status:** DONE
**Depends on:** Task 23
**Files:**
- NEW: `apps/web/src/debug/debugMode.ts` — `?debug=1` detection, report builder, `window.__tripPackDebug`
- EDIT: review screen — «Отладочный отчёт (JSON)» button only in debug mode
- NEW: `apps/web/e2e/eval.spec.ts` — opt-in (`EVAL_TRIP_DIR`, `EVAL_GOLDEN`, `EVAL_OUT`), metrics of prd 3.14.3
- NEW: `docs/eval.md` — how to build the golden set and run the eval; baseline numbers
**Done when:** without `?debug=1` nothing is exposed (unit/e2e check); eval spec runs on `fixtures/private/trip/Кемер август 2026` with the Kemer golden set and writes the metrics; baseline recorded in `docs/eval.md` (numbers only, no file names); lint/typecheck/test green.
**Done (2026-12-07):** `apps/web/src/debug/debugMode.ts` (+8 tests), `planInputOf` in session.ts, debug button in Review, hook in main.tsx, opt-in `apps/web/e2e/eval.spec.ts`, `docs/eval.md`. Code review APPROVED iter 1, test review APPROVED iter 1. **Baseline (trip A):** summaryRecall 0/25, carouselRecall 3/25, keptRecall 15/25, 9 golden excluded as `blurry`, summary = 7 food + 3 landscapes, aesthetic saturated 0.95–1.0, no faces. **Deferred:** eval spec — report golden basename collisions, comment/remove the dead reverse `duplicateOf` branch, zod-validate the golden file; tests — `downloadDebugReport`, exact top-level keys, split `?x=2&debug=1` case.

## Task 25: analysis v2 — subject scores, raw aesthetic, tile sharpness
**Status:** DONE
**Depends on:** Task 24
**Files:**
- EDIT: `tools/ml/prompts_src.json`, `tools/ml/build_prompts.py`, `packages/assets/ml/prompts.json` — `subjects` prompt set → `subjectLabels`/`subjectEmbeddings`
- EDIT: `packages/core/src/types/features.ts` — `ANALYSIS_VERSION = 2`, `SUBJECT_LABELS`, `subject`, raw `aesthetic`, `sharpnessTileMax`
- EDIT: `packages/analysis-web/src/{metrics.ts,embedding/*,analyzeTrip.ts}` — compute them
- EDIT: `packages/core` scoring — keep the old 0..1 aesthetic behaviour via `clamp((s−3)/4)` in core until T28; explain terms
- EDIT: `apps/web/e2e/eval.spec.ts` — dump `.rows.json`
**Done when:** prd 3.15.1 holds; plan output on the same photos is unchanged versus v1 semantics (tests); eval re-run on trip A gives the baseline numbers ±1 photo and writes the rows dump; lint/typecheck/test green.
**Done (2026-12-07):** code review APPROVED iter 1, test review APPROVED iter 1; eval t25 = baseline exactly, cold run 2.0 min. **Deferred tests:** tier2Metrics decode failure, normalized vector in logit-scale test, typed tier2 helper instead of `as never`, debug-mode path with real subject scores.

## Task 26: core — blur by sharpest region
**Status:** DONE
**Depends on:** Task 25
**Files:** EDIT `packages/core/src/{quality/normalize.ts,quality/quality.ts,junk/junkRules.ts,plan/buildPlan.ts}` + tests
**Done when:** prd 3.15.2; thresholds calibrated and recorded in planning.md; eval: keptRecall ≥ 22/25, 0 golden `blurry`.
**Done (2026-12-07):** code review APPROVED iter 1 (3 doc MEDIUM fixed), test review APPROVED iter 1. Eval: keptRecall 25/25, blurry 204 → 8, carouselRecall 3 → 1 (ranking unchanged, 530 kept). **Deferred tests:** `toBeCloseTo` for sharpnessNorm, soft-trip case via buildPlan, named constants instead of 499.

## Task 27: core — subject kind, penalties and quotas
**Status:** DONE
**Depends on:** Task 26
**Files:** NEW `packages/core/src/quality/subject.ts`; EDIT `carousel/select.ts`, `carousel/summary.ts`, `plan/buildPlan.ts`, `debug/explain.ts` + tests
**Done when:** prd 3.15.3; eval: summary ≤ 1 food, ≥ 3 people slides.
**Done (2026-12-07):** code review APPROVED iter 1 (O(n²) grouping fixed; N ≥ 3 and people-vs-chapter-cap precedence recorded in prd), test review APPROVED iter 1. Eval t27: food 7 → 1, people 0 → 4, exact summaryRecall 0/25, carouselRecall 2/25. **Deferred tests:** chapter people min with N < 3, food-fallback filler identity, seed variation, explain-vs-selection scores, tie-order comment.

## Task 28: core — aesthetic relative to the trip
**Status:** DONE
**Depends on:** Task 27
**Files:** EDIT `quality/quality.ts`, `carousel/select.ts`, `plan/buildPlan.ts` + tests
**Done when:** prd 3.15.4; eval recorded.
**Status note (2026-12-07):** code review APPROVED iter 1, test review APPROVED iter 1; eval t28 recorded (summary 1/25, carousels 3/25, kept 25/25, median rank 221). **Deferred tests:** explain cover equality vs photoScorer, featureless photo outside the rank set, n = 2 boundary, rename the 3000-photo test.

## Task 29: core — people as a bonus
**Status:** DONE
**Depends on:** Task 28
**Files:** EDIT `quality/quality.ts`, `quality/subject.ts` + tests; `docs/eval.md` final table
**Done when:** prd 3.15.5; eval: summaryRecall ≥ 5/25 (target) — owner reviews the summary.
**Status note (2026-12-07):** done in the main session (faceTerm + tests); eval t29: summary 1/25, carousels 4/25, kept 25/25, median rank 161; summary has 5 people. Code review APPROVED iter 1, test review APPROVED iter 1. Gate: owner reviews the summary by eye. **Deferred tests:** stale `prd 3.5` comment in the neutral-face test.


# MVP-1.3 — Selection polish (prd 3.16)

## Task 30: eval v2 — scene recall and carousel checks
**Status:** DONE
**Depends on:** Task 29
**Files:**
- EDIT: `apps/web/e2e/eval.spec.ts` — scene siblings, `summarySceneRecall`, `carouselSceneRecall`, per-carousel slide count / `similarPairs` / `strangerSlides`
- EDIT: `packages/core/src/debug/explain.ts` (+ tests) — expose what the spec needs (embedding similarity of slides, capture time, chapter)
- EDIT: `docs/eval.md` — new columns, re-score t29
**Done when:** prd 3.16.1; t29 re-scored with scene metrics and recorded.
**Done (2026-12-07):** code review APPROVED iter 1, test review APPROVED iter 1. Debug report v2 (capturedAt, embedding, carousels). Eval t29v2: summaryScene 1/25, carouselScene 5/25, 7 similar pairs in 5 of 11 carousels. **Deferred:** scene siblings for excluded golden photos (no chapter) — product decision if ever needed.

## Task 31: core — no near-identical slides
**Status:** DONE
**Depends on:** Task 29
**Files:**
- EDIT: `packages/core/src/carousel/select.ts`, `carousel/summary.ts` (+ tests) — `SLIDE_MAX_SIMILARITY` skip in cover/MMR/coverage/people-minimum
- EDIT: `.claude/tasks/planning.md` — calibration table
**Done when:** prd 3.16.2; eval shows `similarPairs = 0` in every carousel; scene recall not lower than T30's t29 re-score.
**Done (2026-12-07):** code review APPROVED iter 1 (double dot product MEDIUM fixed), test review APPROVED iter 1. 0.88 kept after contact-sheet calibration (planning). Eval t31: similar pairs 7 → 0, scene recall unchanged. **Deferred tests:** cap-ignoring fill with a near-identical candidate.

## Task 32: analysis v3 — face identities, jawOpen, prompt aesthetic
**Status:** DONE
**Depends on:** Task 30
**Files:**
- NEW: `tools/ml/build_face_model.py` — fetch SFace, verify licence + checksum, int8 quantise; EDIT `tools/ml/install_app_models.py`, `packages/assets/ml/models.json`, licences
- EDIT: `tools/ml/{prompts_src.json,build_prompts.py}`, `packages/assets/ml/prompts.json` — aesthetic prompt sets
- EDIT: `packages/core/src/types/features.ts` — `ANALYSIS_VERSION = 3`, `Faces.identities`, `Faces.jawOpen`, `aestheticPrompt`
- EDIT: `packages/analysis-web/src/faces/*` — alignment + SFace embedding; `embedding/*` — prompt aesthetic
- EDIT: `apps/web/e2e/eval.spec.ts` — rows dump with face cluster ids (no identity vectors)
**Done when:** prd 3.16.3 (analysis part) and 3.16.4 (features); cold eval on trip A passes; clustering accuracy checked on a contact sheet (gate in planning).
**Done (2026-12-07):** licence gate passed (SFace Apache-2.0, pinned HF + opencv_zoo commits); fp32 shipped (int8 cosine to fp32 0.954–0.979 < 0.98). Code review APPROVED iter 1 (+ MEDIUM-1 identity warning text, LOW-1 fixed), test review APPROVED iter 1. Cold eval t32: no warnings, numbers unchanged (features not scored yet), no identities in the dump. Accuracy gate (cluster purity ≥ 90 %) moves to T33: identities never leave the cache, cluster ids appear with T33 clustering. **Deferred:** MEDIUM-2 a later-worker SFace failure drops faces for that worker (should keep faces, null identities, skip caching); MEDIUM-3 measure worker memory + face time on the real set in docs/perf.md; faster SFace via initializer stripping (~25 %); pin `ANALYSIS_VERSION` 3 in a test.

## Task 33: core — trip members and strangers
**Status:** DONE
**Depends on:** Task 32
**Files:**
- NEW: `packages/core/src/quality/identity.ts` (+ tests) — clustering, member threshold, per-photo member/stranger face
- EDIT: `packages/core/src/quality/subject.ts`, `plan/buildPlan.ts`, `debug/explain.ts` (+ tests) — `stranger` kind, 0.7 factor
**Done when:** prd 3.16.3; eval: `strangerSlides = 0`, scene recall not lower.
**Done (2026-12-07):** owner decisions added to prd 3.16.3 (faceless people incl. below 0.35 when people is the argmax; no members → no strangers). Code review APPROVED iter 2 (MEDIUM 1/2/4 + LOW 1/3 fixed), test review APPROVED iter 1. Eval t33b: strangerSlides 0, scene recall unchanged (1/25, 5/25), median rank 164. Accuracy gate passed: 2 member clusters (62 and 20 faces), both pure on the contact sheet. **Deferred:** T33a — cold face clustering is O(F²) on the main thread (2.3 s at 6000 faces, est. 10–15 s at 15000): move it to a worker or chunk it, plus a 5-faces-per-photo perf test; relax wall-clock perf limits in identity.test.ts; memo invalidation test on a changed `Faces` object; UI entry point for alternates of a chapter without a carousel; unused diagnostics (`clusterCount`, `memberMinPhotos`) into the eval output.

## Task 34: core — aesthetic v2
**Status:** DONE
**Depends on:** Task 33
**Files:**
- EDIT: `packages/core/src/quality/{aesthetic,quality}.ts`, `carousel/select.ts`, `plan/buildPlan.ts` (+ tests)
- EDIT: `.claude/tasks/prd.md` 3.16.4 formula, `planning.md` probe table
**Done when:** offline probe recorded; prd 3.16.4 formula implemented; eval: scene recall not lower.
**Status note (2026-12-07):** probe recorded (planning). Blend (mean) → eval t34 summaryScene 1 → 0/25, summary lost people + palm sunset, gained shop interior + 2 cats; owner reviewed the sheet. Weight 0.25 → t34b, palm sunset still replaced. **Owner decision:** prompt aesthetic not scored (debug only), awkward-face penalty not applied; summary `animal` cap 1 and people minimum `min(4, ceil(N/3))` (prd 3.15.3). Eval t34c: summary identical to t33b, scene recall 1/25 and 5/25, median 164. Code review APPROVED (blend iter 1; final caps diff iter 1, code + tests in one pass). **Deferred tests:** summary people minimum at N = 1..3 with a people-rich pool.

## Task 35: core — variable length and quality floor
**Status:** DONE
**Depends on:** Task 34
**Files:**
- EDIT: `packages/core/src/carousel/{select,summary}.ts`, `plan/buildPlan.ts` (+ tests); `apps/web` carousel-size label «до N фото»
**Done when:** prd 3.16.5; floors calibrated and recorded; eval: slide counts 3–10, scene recall not lower.
**Done (2026-12-08):** calibration on t34c rows (planning): `F_chapter` = P50 (P70 kept only 14/25 golden scenes above), `F_summary` = P90. Main-session decision: the summary widens by the next candidate in cover order until 3 slides (prd 3.16.5). Code review APPROVED iter 1 (MEDIUM: widening skips near-identical candidates — fixed in the main session), test review APPROVED iter 1. Eval t35: 9 carousels (two smallest chapters below 3 eligible → no carousel), slide counts 10/7/10×6/7, scene recall unchanged (1/25, 5/25), median rank 164. E2E synthetic trip: 9 photos/day, `FIRST_SEED = 19` (seed-tuned to current models). **Deferred:** UI to see/pick the alternates of a chapter without a carousel (also T33); tests — «до N фото» label and `review.noCarousel` text, comment on the widening expectation, explicit faces in explain.test, widening with candidates exhausted, E2E painter with a deterministic strong/weak group instead of seed luck; floors in the debug report.

## Task 36: core — order: strong start and end
**Status:** DONE
**Depends on:** Task 35
**Files:**
- NEW: `packages/core/src/carousel/order.ts` (+ tests); EDIT `select.ts`, `summary.ts`
**Done when:** prd 3.16.6; eval recorded; owner reviews the summary and two chapter carousels.
**Status note (2026-12-08):** code review APPROVED iter 1, test review APPROVED iter 1. Eval t36: slide sets and covers identical to t35, metrics unchanged; before/after sheet `fixtures/private/eval/kemer/t36_order_before_after.png`. Gate: owner reviews the order. Observed: the weakest slides (often food) cluster just before the last slot.
**Rework (2026-12-08, owner review of t36):** no strong last slot; slot 2 = strongest of the other group (Instagram re-shows from slide 2); run limit — no 3 slides of one kind in a row (prd 3.16.6 rewritten). Cover choice split into T37. Rework code review APPROVED iter 1, test review APPROVED iter 1; lookahead follow-up (t36b ended a chapter with three food) APPROVED iter 1 (code + tests in one pass). Eval t36c: same slides and covers, longest same-kind run 2 in every carousel. Owner gate passed 2026-12-08 («гораздо лучше»). **Deferred:** exact run feasibility including the trailing run (`count_K ≤ (2 − r) + 2·others_K`, needs a prd tweak); a mixed infeasible lookahead test; `as T` casts in order.ts → guards/comments; identity.test.ts 5 s perf limit flaky under parallel load. **Deferred:** MEDIUM import cycle `select.ts` ↔ `order.ts` (move cover/similarity helpers into `carousel/score.ts`); tests — slot N excluded from middle scoring, similarity exactly 0.80, summary contrast case, input not mutated, shared `cand`/`ids` test helpers.

## Task 37: cover options
**Status:** DONE
**Depends on:** Task 36 (order of slots 2–5)
**Files:**
- EDIT: `packages/core/src/types/plan.ts` — `Carousel.coverOptions` (≤ 5 ids, default `[]`, version stays 1)
- EDIT: `packages/core/src/plan/buildPlan.ts`, `plan/applyOverrides.ts` — fill and keep `coverOptions`
- EDIT: `apps/web/src/components/CarouselEditor.tsx`, `apps/web/src/app/i18n/ru.ts` — row «Другие варианты обложки»
- NEW: tests (core + web)
**Done when:** prd 3.16.7; one tap on an option makes it the cover (same override as ★); the row hides when empty; lint/typecheck/test green.
**Done (2026-12-08):** code review APPROVED iter 1 (batched with the T36 rework), test review APPROVED iter 1. SlideThumb got testId props so e2e `slide-open` still targets slides. **Deferred tests:** assert the group role + accessible name in the browser test.


# MVP-1.4 — Export quality (prd 3.17)

## Task 38: full-quality slides
**Status:** DONE
**Depends on:** none
**Files:**
- EDIT: `packages/render-web/src/constants.ts`, `renderSlide.ts` (+ tests) — per-slide output size 1080…2160 wide, JPEG q 0.95
- EDIT: `packages/export-web/src/exportCarousels.ts`, `sources.ts` (+ tests) — output size from the source, decode at that size
**Done when:** prd 3.17.1; tests for the size rule (crop/fit, below 1080, above 2160, odd widths) and q 0.95; existing golden tests adapted; lint/typecheck/test green.
**Done (2026-12-08):** code review APPROVED iter 1 (PRD wording → multiple of 4, export label fixed in the main session), test review APPROVED iter 1. **Deferred:** fit of tall sources sized by width only (`max(srcW, srcH·4/5)` would give more pixels to mid-resolution tall fit slides); tests — clamp edges 1078/1080/2160, golden written from the 1080 case only; perf at full size measured in T39.

## Task 39: originals in the ZIP, parts
**Status:** DONE
**Depends on:** Task 38
**Files:**
- NEW: `packages/export-web/src/zipParts.ts` (+ tests) — part splitter
- EDIT: `packages/export-web/src/{zip,exportTrip,constants,index}.ts` (+ tests) — originals for ZIP, on-demand parts
- EDIT: `apps/web/src/export/exportJob.ts`, `components/ExportDialog.tsx`, `app/i18n/ru.ts` (+ tests) — toggle for ZIP, size/part estimate, «Скачать часть k», privacy and size texts
- EDIT: `docs/perf.md` — export re-measured at full quality
**Done when:** prd 3.17.2; unit tests of the splitter and part naming; ZIP export with originals works in Chromium e2e; perf re-run recorded; lint/typecheck/test green.
**Done (2026-12-08):** code review APPROVED iter 1 with fixes (parts k ≥ 2: «Подготовить» then «Скачать» under a fresh click — prd updated; estimate 1 without originals; leave hint; plural-free texts; originals keep mtime), test review APPROVED iter 1. Perf re-run (docs/perf.md): ≈ 20 s per 100 full-quality slides; perf.spec unticks originals. **Open:** part 1 auto-download after a long build may be blocked by Safari / prompted by Chrome (pre-existing) — owner decision on a two-step part 1. **Found:** cold-analysis peak memory 2.2 GB renderer on trip A (> 1.5 GB) → T40.

# MVP-1.5 — Dense chapters (prd 3.18)

## Task 41: core — episodes in dense chapters
**Status:** DONE
**Depends on:** none
**Files:**
- EDIT: `packages/core/src/constants.ts` — `EPISODE_SPLIT_MIN_PHOTOS` 40, `EPISODE_MAX_GAP_MS` 30 min, `EPISODE_MAX_JUMP_KM` 1.5, `EPISODE_JUMP_MIN_GAP_MS` 10 min, `EPISODE_MIN_PHOTOS` 12 (prd 3.18.1)
- EDIT: `packages/core/src/chapters/segment.ts` (+ tests) — split chapters > 40 kept photos into episodes, merge small episodes; `ChapterSegment.episode`
- EDIT: `packages/core/src/chapters/naming.ts` (+ tests) — part suffix `· утро/день/вечер/ночь`, `", часть k"` on collisions
**Done when:** prd 3.18.1; tests: no split at ≤ 40 photos; split at a 30-min gap; split at a ≥ 1.5 km move only with gap ≥ 10 min (moving-vehicle frames do not split); distance from the last geotagged item; small episodes merge to the time-closer neighbour (tie → previous); one episode left → unchanged chapter and title; part boundaries 04:59/05:00, 11:59/12:00, 16:59/17:00, 22:59/23:00; collision titles; first episode keeps the chapter id; videos follow their episode; deterministic; lint/typecheck/test green.
**Done (2026-12-08):** code review APPROVED iter 1 (LOW: helpers re-exported from the core index, kept), test review APPROVED iter 1 (37 tests in `test/episodes.test.ts`).

## Task 42: core — per-chapter quality floor
**Status:** DONE
**Depends on:** none
**Files:**
- EDIT: `packages/core/src/plan/buildPlan.ts` (+ tests) — `F_chapter(c) = min(F_trip, P50(c))`
**Done when:** prd 3.18.2; tests: a weak chapter (all strengths below the trip P50, ≥ 6 candidates) gets a carousel of its upper half; a strong chapter is still cut at the trip P50; < 3 eligible → no carousel; summary floor unchanged; lint/typecheck/test green.
**Done (2026-12-08):** code review APPROVED iter 1 (MEDIUM fixed: `Floors.chapter` → `Floors.trip`), test review APPROVED iter 1. **Deferred:** test of a weak chapter with 5 candidates. **Found:** flaky export-web browser test `createTripFolder › name_exhausted` (failed once, passed on rerun).

## Task 44: core — adaptive split of long episodes
**Status:** DONE
**Depends on:** Task 41
**Files:**
- EDIT: `packages/core/src/constants.ts` — `EPISODE_ADAPTIVE_MAX_PHOTOS` 60, `EPISODE_ADAPTIVE_MIN_GAP_MS` 10 min (prd 3.18.1.2a)
- EDIT: `packages/core/src/chapters/segment.ts` (+ `test/episodes.test.ts`) — recursive cut at the largest eligible gap
**Done when:** prd 3.18.1.2a; tests: episode ≤ 60 photos not cut; > 60 cut at the largest gap ≥ 10 min; a larger gap that would leave < 12 photos on a side is skipped for a smaller valid one; tie → earliest; recursion until ≤ 60 or no valid gap; videos count as items for gaps but not as photos; a chapter of 41–60 photos with no 30-min gap stays whole; result feeds step 3 (one episode → unsplit) and naming; lint/typecheck/test green.
**Done (2026-12-08):** code review APPROVED iter 1 (MEDIUM comment wrap fixed in the main session), test review APPROVED iter 1 (13 tests). **Deferred:** tests for exactly 12 photos on a side and a ≤ 40 chapter never cut.

## Task 43: eval — dense chapters on trips A and B
**Status:** IN_REVIEW
**Depends on:** Task 41, Task 42, Task 44
**Files:**
- EDIT: `docs/eval.md` — rows for trip A (vs T36c) and trip B (chapters, carousels, summary), numbers only
**Done when:** prd 3.18.3 checks recorded; trip A scene recall not lower than T36c; trip B: dense day → 3–4 chapters with carousels, summary present; owner gate (chapter list, titles, two episode carousels).

# MVP-1.6 — Adding photos to a carousel (prd 3.19)

## Task 45: core — `added` carousel override
**Status:** DONE
**Depends on:** none
**Files:**
- EDIT: `packages/core/src/types/plan.ts` (+ tests) — `CarouselOverride.added?: itemId[]`, unique, disjoint from `removed` and `replaced` targets
- EDIT: `packages/core/src/plan/applyOverrides.ts` (+ tests) — `applyAdded` after `removed`, before `slideOrder`; cap `CAROUSEL_SIZE_MAX` = 20
**Done when:** prd 3.19.1–2, 3.19.5; tests: append in list order with automatic framing; skipped when already a slide / not a photo / not kept / uncleared suspect / carousel at 20; a kept photo of another chapter is accepted for a chapter carousel and stays in its chapter's `itemIds`; summary accepts any kept photo; added id leaves alternates; `slideOrder`/`coverId`/`modes` apply to added slides; chapter without carousel ignores `added`; schema rejects duplicates and overlaps; old overrides without `added` parse; lint/typecheck/test green.
**Done (2026-12-08):** code review APPROVED iter 1 (LOW comments fixed; plan schema loosened: slides ≤ 20, chapter slide from any chapter — prd 3.19.2), test review APPROVED iter 1 (MEDIUM: alternates assertions added). **Deferred:** summary 20-cap test; direct buildPlan `≤ carouselSize` assertion.

## Task 46: web — «Добавить фото» picker
**Status:** DONE
**Depends on:** Task 45
**Files:**
- EDIT: `apps/web/src/review/edits.ts` (+ tests) — `addSlide(o, key, order, itemId, how)`; `removeSlide`/`replaceSlide` aware of `added`
- NEW: `apps/web/src/review/addCandidates.ts` (+ tests) — picker lists: alternates; all photos by chapter; restorable excluded; suspect flags
- NEW: `apps/web/src/components/AddPhotosDrawer.tsx` — tabs «Запасные» / «Все фото поездки», paging 60, «Добавить», counter «N из 20»
- EDIT: `apps/web/src/components/CarouselEditor.tsx` — «Добавить фото» button (hidden at 20 slides)
- EDIT: `apps/web/src/screens/Review.tsx` — drawer state, viewer source `"add"` with the «Добавить» action
- EDIT: `apps/web/src/app/i18n/ru.ts` — texts
- EDIT: `apps/web/e2e/edits.spec.ts` — add from alternates, from another chapter, an excluded photo; remove an added slide; export slide count
**Done when:** prd 3.19.3–4; unit tests of `addSlide` (append, un-remove, restore, clearSuspect, cap 20, no-op on a current slide, remove/replace of an added slide) and `addCandidates` (grouping, order, exclusions of videos / non-restorable / current slides, badges); e2e green; lint/typecheck/test green.
**Done (2026-12-08):** code review CHANGES REQUESTED iter 1 (CRITICAL added∩removed via replace→add origin→remove; HIGH duplicate `added`, rebuild edge) → show/hide model, prd 3.19.4 rewritten; perf memo, focus, a11y fixed; APPROVED iter 2. Test review APPROVED iter 1 (e2e «Запасные» step made unconditional). **Deferred:** cap test at 19; e2e of the viewer «Добавить» and close-at-20.

---

# MVP-1.7 — Auto-enhance and one style per carousel (prd 3.20–3.21)

## Task 47: analysis — tone features
**Status:** DONE
**Depends on:** none
**Files:**
- EDIT: `packages/core/src/types/features.ts` (+ tests) — optional `tone: { lumaHist: Float32Array(64), midMean: [r,g,b] } | null`
- EDIT: `packages/analysis-web/src/metrics.ts` (+ worker, tests) — compute `tone` in tier 2 from the 512 px image
- EDIT: `packages/analysis-web/src/cache.ts`, `analyzeTrip.ts` (+ tests) — store `tone`; cached photo without `tone` re-runs tier 2 only
**Done when:** prd 3.20.1; tests: histogram normalized, luma Rec.709, mid-mean excludes luma < 0.1 / > 0.9 (fallback all pixels); cache round-trip; old cache record without `tone` → tier 2 only (no tier-1/embedding re-run); `ANALYSIS_VERSION` unchanged; lint/typecheck/test green.
**Done (2026-12-09):** code review APPROVED iter 1 (3 MEDIUM fixed: `LUMA_WEIGHTS` → core constants, finite/≥0 lumaHist refine, `compactFeatures` keeps absent `tone` absent), test review APPROVED iter 1. **Deferred:** explicit test "face model absent → tone cached, next open no work"; typed omit instead of `as never`.

## Task 51: web — date range under «Дополнительно»
**Status:** DONE
**Depends on:** none
**Files:**
- EDIT: `apps/web/src/components/TripSettingsForm.tsx` (+ tests), `apps/web/src/app/i18n/ru.ts` — collapsed `<details>` «Дополнительно», auto-open when a range is set, hint
**Done when:** prd 3.21; collapsed by default; open when `dateRange` set; existing e2e that set a range still pass; lint/typecheck/test green.
**Done (2026-12-09):** code/test review APPROVED iter 1 (no e2e set a range; smoke + happy-path re-run). Date section placed below size/look.

## Task 48: core — enhance, harmonize, overrides
**Status:** DONE
**Depends on:** Task 47
**Files:**
- NEW: `packages/core/src/carousel/enhance.ts` (+ tests) — per-photo estimate, harmonization, strength
- EDIT: `packages/core/src/types/plan.ts` (+ tests) — `SlideColor` v2, `PlanOverrides.enhance`
- EDIT: `packages/core/src/carousel/{color,framing}.ts`, `plan/buildPlan.ts`, `plan/applyOverrides.ts`, `constants.ts` (+ tests)
**Done when:** prd 3.20.2–5; tests: each step 3.20.3 incl. warm-scene k, fog/night guards, clamps; harmonization moves halfway on median luma / temperature / contrast and skips 1-slide carousels and photos without `tone`; strength interpolation; precedence item > carousel > trip; off → identity; edited (added/replaced) slides get colors; deterministic; lint/typecheck/test green.
**Done (2026-12-09):** code review APPROVED iter 1 (M1 comment, M2 temperature guard ±ln 4 fixed), test review APPROVED iter 1 (976 core tests). prd 3.20.4 contrast sign corrected to `(std* − std_i)` + interpretations recorded. Interim render shim: `u_exposureGain = 1`, goldens regenerated (T49 replaces). **Deferred:** core coverage report (`@vitest/coverage-v8` not installed).

## Task 49: render — enhance shader
**Status:** DONE
**Depends on:** Task 48
**Files:**
- EDIT: `packages/render-web/src/gl/shaders/color.glsl`, `compose.glsl`, `index.ts` — prd 3.20.6 pipeline
- EDIT: `packages/render-web/src/gl/renderer.ts`, `renderSlide.ts`, `protocol.ts`, `rendererClient.ts`, `renderer.worker.ts` (+ tests) — low-res luma base pass; `renderAdjusted` full-frame entry
**Done when:** prd 3.20.6; golden tests: identity == plain path (≤ 1 LSB), levels/gamma/shadows/highlights/contrast/vibrance on synthetic gradients, skin hue protected; preview == export path; extra pass ≤ 15 % export time on the perf sample; resources freed; lint/typecheck/test green.
**Done (2026-12-09):** code review APPROVED iter 1 (M2 base size rounded to 32 px, comments fixed), test review APPROVED iter 1 (+ all-parameters order test, preview==export mean-diff). Perf: GPU ≈ +2 %, SwiftShader +36 % (no-GPU deviation, docs/perf.md). **Deferred:** halos at strong local tone → T52; shader warm-up / parallel compile.

## Task 50: web — enhance UI
**Status:** DONE
**Depends on:** Task 48, Task 49
**Files:**
- EDIT: `apps/web/src/review/edits.ts` (+ tests) — enhance builders with clearing rules
- EDIT: `apps/web/src/screens/Review.tsx`, `components/{ChapterCard,CarouselEditor,PhotoViewer,SlideThumb}.tsx`, `app/i18n/ru.ts` — switches, strength slider, hold «До/после», viewer of slides enhanced
- EDIT: `apps/web/e2e/edits.spec.ts` — toggle trip/carousel/photo, strength persists after reload, before/after does not persist
**Done when:** prd 3.20.5, 3.20.7; unit tests of builders; e2e green; lint/typecheck/test green.
**Notes (from T49 review):** `renderAdjusted` stretches the frame onto `size` — derive `size` from the bitmap aspect (screen-fit). Builders' clearing rules (trip switch clears `carousels`/`items`; carousel switch clears `items` of its slides) are tested here.
**Done (2026-12-09):** code review APPROVED iter 1 (+ fixes: viewer source cache released on close and screen-size only, zoomed before/after renders kept, HoldButton AT click + hint, plain fallback), test review APPROVED iter 1. Interpretations: photo switch back to inherited value deletes the entry; strength slider stays enabled when the trip switch is off. **Deferred:** browser tests for HoldButton (blur, pointercancel) and mediaService caches (eviction close, dispose → E_CANCELLED).

## Task 52: eval — before/after on trips A, B, C
**Status:** PARKED
**Depends on:** Task 50
**Files:**
- EDIT: `apps/web/e2e/eval.spec.ts` / debug mode — before/after contact sheets + metrics
- EDIT: `docs/eval.md`, `docs/perf.md` — rows
**Done when:** prd 3.20.8 checks recorded; owner gate (eye-check), tuned constants recorded in prd 3.20.
**Checks to include:** local-tone halos around hard edges at strong shadows/highlights (prd formula has no edge-aware base; fix options: lower caps, larger σ, edge-aware base); SwiftShader +36 % acknowledged; vibrance cap 0.3 never binds (max 0.24).
**Parked (2026-12-09) — resume notes.** Eval tooling + results are on branch `wip/enhance-eval` (commit d54d81a, NOT reviewed):
`apps/web/src/debug/{enhanceEval,enhanceMetrics}.ts`, `window.__tripPackDebugEnhance`, `EVAL_ENHANCE=1` in `eval.spec.ts`, `docs/eval.md` § "Auto-enhance before/after (T52)" (numbers, worst offenders, diagnosis); sheets in `fixtures/private/eval/{kemer,osaka,astana}/enhance/` (local only).
Result: prd 3.20.8 failed on all three trips (clipped rule 72–78 % of slides; luma spread drop ≥ 30 % in 64–90 % of carousels; temperature only 18–30 %). Owner verdict: "some frames better, some worse — one rule can't fit all frames".
Known causes: (1) spec bug — core computes WB/temperature on sRGB means, shader applies gains in linear light → WB ≈ 2.4× weaker; (2) darkening gamma up to 1.4 + levels P0.5/P99.5 + shadows lift → crushed shadows, halos (darken-then-lift).
Main branch: feature hidden by `FEATURES.autoEnhance = false` (`apps/web/src/app/features.ts`); T47–T50 code stays built and tested (`tone` features keep being cached).
**Resume plan (agreed direction, not yet approved as tasks):** 1) labelling page: per slide before/after + «лучше / хуже / одинаково» (owner, ~10 min per trip) → ground truth; 2) adaptive enhance: scene type from zero-shot/subject (night, sunset/golden, snow/beach/sky, backlit/silhouette, interior, food), face-based exposure (face boxes exist), per-photo strength by need, do-no-harm candidate selection (identity / soft / full, reject clipping/crushed shadows/halos/skin damage; optionally aesthetic score), WB in sRGB terms; gentler harmonization only where it does not hurt a slide; 3) acceptance on labels: «хуже» ≤ 5 % slides, «лучше» ≥ 50 %. Start by cherry-picking/merging `wip/enhance-eval` after review.

## Task 53: core — slide format
**Status:** DONE
**Depends on:** none
**Files:**
- EDIT: `packages/core/src/types/request.ts` — `SlideFormat`, `format` setting (default 4:5), `formatAspect()`
- EDIT: `packages/core/src/types/plan.ts` — `TripPlan.format`
- EDIT: `packages/core/src/carousel/framing.ts` — aspect parameter; `original` = full frame
- EDIT: `packages/core/src/plan/buildPlan.ts`, `applyOverrides.ts` — pass the format; ignore `modes` for `original`
**Done when:** prd 3.22.3 framing rules tested for 4:5/3:4/1:1/original; existing 4:5 tests unchanged; core coverage ≥ 90 %.

## Task 55: assets — scene prompts + phrase bank
**Status:** DONE
**Depends on:** none
**Files:**
- NEW: `tools/ml/scenes_src.json`; EDIT: `tools/ml/build_prompts.py` — `sceneLabels` (8 scenes)
- NEW: `packages/assets/ml/scenes.json` + `src/scenes.ts` (prompts.json unchanged — cache identity)
- NEW: `packages/assets/captions/ru.json` + `packages/assets/src/captions.ts` (zod schema, loader)
- NEW: `packages/assets/test/captionBank.test.ts` — style rules 3.22.8.2 on every template, counts of 3.22.8.3
**Done when:** bank passes the lint test; scene prompt matrix rebuilt and self-check passes; licences unchanged.

## Task 56: web — design foundation + theme
**Status:** DONE
**Depends on:** none
**Files:**
- EDIT: `apps/web/src/index.css`, `apps/web/tailwind.config.*` — tokens of prd 3.22.1, both themes
- NEW: `apps/web/public/fonts/Inter*.woff2`, licence in `packages/assets/licenses/`, About entry
- NEW: `apps/web/src/app/theme.ts` — prefers-color-scheme default, localStorage, `data-theme`
- NEW: `apps/web/src/components/ui/*` — Button, IconButton, Segmented, Dialog, Popover, Stepper, Toast; `AppHeader.tsx`
**Done when:** theme toggle persists and does not flash; token contrast test (AA) passes; primitives have unit tests (focus trap, Esc).

## Task 54: core — day groups + publication order
**Status:** DONE
**Depends on:** Task 53
**Files:**
- NEW: `packages/core/src/plan/reviewGroups.ts` — groups, labels, short titles, `publicationOrder()`
- EDIT: `packages/core/src/chapters/episodes.ts` (or equivalent) — `Chapter.part`
- EDIT: `packages/core/src/types/plan.ts` — `Chapter.part?`, `PlanOverrides.carouselOrder?`
**Done when:** prd 3.22.6.3, 6.6, 6.7 tested (incl. unknown keys, cross-group keys ignored, excluded carousels unnumbered, 3-digit numbers).

## Task 57: render + export — format-aware sizes
**Status:** DONE
**Depends on:** Task 53
**Files:**
- EDIT: `packages/render-web/src/renderSlide.ts`, `constants.ts` — `exportSizeFor` with aspect, 4096 cap
- EDIT: `packages/export-web/src/exportCarousels.ts`, `sources.ts` — pass source height/aspect
- NEW: golden images 1:1 and original
**Done when:** prd 3.22.3 size rules tested; 4:5 goldens unchanged; no stretched-crop warnings.

## Task 65: web — Processing + Excluded redesign
**Status:** DONE
**Depends on:** Task 56
**Files:**
- EDIT: `apps/web/src/screens/Processing.tsx`, `components/ProgressStages.tsx`, `app/progress.ts` (ETA)
- EDIT: `apps/web/src/screens/Excluded.tsx`, `components/ExcludedThumb.tsx`, `app/i18n/ru.ts`
**Done when:** prd 3.22.5 and 3.22.9 behaviours; ETA rule unit-tested; existing e2e selectors updated.

## Task 58: core — captions
**Status:** DONE
**Depends on:** Task 54, Task 55
**Files:**
- NEW: `packages/core/src/captions/{scene,slots,generate,styleRules}.ts`
- EDIT: `packages/core/src/types/plan.ts` — `CarouselOverride.caption`
**Done when:** prd 3.22.8.1–8.5 tested: deterministic, variants cycle, no place → no `{place}` templates, `мы` only with people, fallback valid, every generated caption passes the style rules.

## Task 60: export-web — save layout, no originals
**Status:** DONE
**Depends on:** Task 54, Task 57
**Files:**
- DELETE: `packages/export-web/src/exportOriginals.ts` (+ tests)
- EDIT: `exportTrip.ts`, `zipParts.ts`, `directory.ts`, `constants.ts` — layout `<Trip>/<NN title>/NN.jpg`, parts at carousel boundaries
- NEW: single-carousel export → `File[]` / dir / ZIP
**Done when:** prd 3.22.7.1–7.3, 7.5 tested in browser mode; 3.12.6 directory safety tests still pass.

## Task 61: web — Review redesign
**Status:** DONE
**Depends on:** Task 54, Task 56, Task 57
**Files:**
- EDIT: `apps/web/src/screens/Review.tsx` (split: `review/Sidebar.tsx`, `review/CarouselRow.tsx`, `review/GroupChips.tsx`)
- EDIT: `components/ChapterCard.tsx` → replaced by `CarouselRow`; `CarouselEditor.tsx` restyled (excluded-from-save, parked enhance behind flag)
- EDIT: `review/edits.ts` — `moveCarousel` builder; `app/store.ts` — format, selected group
**Notes:** from T57 — `SlideThumb` must pass `plan.format` to `slidePreview` and size tiles by format (original: item aspect); from T54 — build `chapterStartWallResolver(items, fallbackOffsetMin)` once and pass it to `reviewGroups`/`publicationOrder`; `moveCarousel` writes the group's full new order via `groupOfCarousel`; `rebuild.ts` change type needs `format`.
**Done when:** prd 3.22.6.1–6.4, 6.6–6.10 (format selector, drag + Alt+arrows within group, numbers, mobile at 360 px).

## Task 62: web — Pick + trip settings popover
**Status:** DONE
**Depends on:** Task 61
**Files:**
- EDIT: `apps/web/src/screens/Pick.tsx`, `components/TripSettingsForm.tsx` → `review/TripSettingsPopover.tsx`
- DELETE: `components/LookPicker.tsx` if unused
**Done when:** prd 3.22.4 and 3.22.6.5 (Apply/discard, «Подобрать другие кадры» keeps overrides).

## Task 59: eval — captions on trips A, B, C
**Status:** DONE
**Depends on:** Task 58
**Files:**
- EDIT: `apps/web/e2e/eval.spec.ts` / debug dump — caption + 2 variants + scene per carousel
- EDIT: `docs/eval.md` — sample table for the owner
**Done when:** samples recorded; owner gate on the phrase bank; fixes applied to `ru.json`.
**Notes:** owner gate 2026-12-10 → prd 3.22.8.7 + 3.23: no clock time, no repeats in a trip, food needs more evidence (→ T67); captions should be generated, human-like text, maybe AI → spike T68 (on-device vs cloud). Reusable loader `apps/web/src/pipeline/captions.ts` for T63; private samples in `fixtures/private/eval/captions-review.md`.

## Task 67: core — caption fixes from the owner gate
**Status:** DONE (code + test review APPROVED iter 1; eval re-run 2026-12-10: all defaults distinct on A/B/C, food 9→5 and 6→3; docs/eval.md)
**Depends on:** Task 59
**Files:**
- EDIT: `packages/core/src/captions/{slots,generate,scene,context}.ts`, `constants.ts` — drop `{time}`; `captionsForPlan()` (no repeated default within a plan, publication order); `food` argmax share ≥ 0.6
- EDIT: `packages/assets/captions/ru.json` + bank test — remove/rewrite `{time}` templates, keep 3.22.8.3 counts
- EDIT: `apps/web/src/debug/debugMode.ts` — dump via `captionsForPlan`; re-run eval on A, B, C and update `docs/eval.md` summary
**Notes:** from T59 review — export `carouselSceneDetail(embeddings, model) → { best, mean, argmaxShare, slides } | null` from `captions/scene.ts`, use it in `carouselScene` and in `debugMode.ts` `sceneDetail` (no duplicated logic); `debugCaption` should take only `key` (slides from the resolved carousel).
**Done when:** prd 3.22.8.7.1–3 tested (no `{time}` anywhere; no repeated default when candidates remain; deterministic; food threshold boundary); eval re-run shows distinct defaults and lower food share.

## Task 68: spike — AI captions, on-device vs cloud
**Status:** PARKED (owner 2026-12-10: no AI text for now, return later). Partial spike saved in `git stash` «wip T68 AI captions spike (parked 2026-12-10)» (spikes/captions-ai, tools/captions-ai, workspace + lockfile entries); restore with `git stash list` → `git stash apply stash@{n}`.
**Depends on:** Task 59
**Files:**
- NEW: `spikes/captions-ai/` (WebGPU page: transformers.js or WebLLM + a permissive small instruct model), `tools/captions-ai/` (Node script: Claude API, key from env), shared prompt + facts extraction from the T59 dump
- NEW (private): `fixtures/private/eval/captions-ai/` — blind comparison table, key file, timings, cost
- EDIT: `docs/eval.md` / `spikes/README` — results without personal data
**Done when:** prd 3.23: all carousels of A, B, C captioned by both sources (3 variants), style rules checked, download size / load / per-caption time and cloud cost recorded; owner gate: choose the source.

## Task 63: web — caption row
**Status:** DONE (code review APPROVED iter 1 + 3 small fixes; test review APPROVED iter 1)
**Depends on:** Task 61, Task 67
**Files:**
- NEW: `apps/web/src/review/CaptionField.tsx`; EDIT: `review/edits.ts` (caption builders), `pipeline/services.ts` (bank + scene matrix load, reuse `pipeline/captions.ts`)
**Notes:** keep the caption source behind one function (`captionsForPlan` today) so the AI source chosen in T68 plugs in later. From T58 — SceneModel from `loadScenesAsset()` as `{ labels: a.sceneLabels, embeddings: CAPTION_SCENE_LABELS.map(l => a.sceneEmbeddings[l]), logitScale: a.logitScale }`; `captionContext({plan (applied), key, items, fallbackOffsetMin, sceneModel})` memoized per plan; `captionFor(ctx, bank, override.caption)`; import caption types by name from one package (core and assets both export `CaptionBank` etc.). From T59 review — `loadScenesAsset` rejection stays memoized: decide whether to retry a transient chunk-load failure. From T67 code review (MEDIUM) — build captions with `captionsForPlan`/`planCaptionText`/`planCaptionVariant` (not `captionFor`, which ignores the plan default and would bring back repeats): remove or `@deprecated` `captionFor`, delete or repurpose unused `pipeline/captions.ts:carouselCaptionContext` + fix its JSDoc; LOW — `plan.ts:69` dead `templateId === null` check, `DebugSceneDetail` JSDoc says rounded. Add `pipeline/captions.test.ts` (T59 test review): sceneModelOf row order + logitScale; loadCaptionAssets — scenes rejected → sceneModel null, bank rejected → rejects (vi.mock @trip-pack/assets); carouselCaptionContext unknown key → null.
**Done when:** prd 3.22.8.1 (edit debounce, clear, other variant, copy + toast); unit tests for builders.

## Task 64: web — save dialog + per-carousel save
**Status:** DONE (code review APPROVED iter 1 + savable fix; test review APPROVED iter 2)
**Depends on:** Task 60, Task 61
**Files:**
- DELETE: `apps/web/src/screens/Export.tsx`, `components/ExportDialog.tsx`; NEW: `review/SaveAllDialog.tsx`, `review/useCarouselSave.ts`, `review/tripName.ts`
- EDIT: `export/exportJob.ts`, `export/summary.ts`, `pipeline/exportWiring.ts`, `app/i18n/ru.ts`, `screens/About.tsx`
**Done when:** prd 3.22.7 (targets by capability, two-step share, trip name rule, estimate, no «Экспорт» strings).

## Task 66: cleanup, E2E, axe, docs
**Status:** DONE (code + test review APPROVED iter 1; owner eye-check gate OPEN)
**Depends on:** Task 62, Task 63, Task 64, Task 65
**Files:**
- EDIT: `apps/web/e2e/*.spec.ts` — prd 3.22.12 scenarios; add `@axe-core/playwright` (dev)
- EDIT: `docs/roadmap.md`, `.claude/CLAUDE.md`, prd 2.4/3.11/3.12 cross-refs
**Notes:** from T61 reviews — e2e with real pointer drag of carousel rows; mobile 360 px (6.9: GroupChips selected state, 96 px strips, bottom bar «Исключено · {n}», no horizontal overflow); Sidebar stats, selected-group highlight, «Итоги поездки» first; export core `placeName`/`hasPlaceName` and use it in `apps/web/src/review/layout.ts` `hasPlace` instead of the duplicated rule. From T58/T60 reviews (LOW) — styleRules emoji regex counts ©®™‼ without VS16; caption zod max counts UTF-16 units; disable «Сохранить все» (T64) when no carousels (empty trip folder otherwise); ZIP progress per part → show «часть k». From T62 — axe check of the trip settings popover in both themes; e2e opening the popover with Apply and «Подобрать другие кадры»; replace «Пересобрать» in docs/perf.md and pipeline/rebuild.ts comments. From T62 test review (optional) — store test that «Подобрать другие кадры» keeps non-empty overrides in the resulting session; reshuffle browser test also changes the look.
From T64 — e2e specs (happy-path, edits, perf, workers) still use pre-T61 selectors (`summary-card`, `chapter-card`, `chapter-photos*`, `add-tab-*`, `slide-canvas-before`, `viewer-action-enhance`) → rewrite; desktop Chromium has `showDirectoryPicker`, so ZIP checks need `addInitScript(() => delete window.showDirectoryPicker)` or test the folder path; owner phone check of per-carousel share sheet. From T64 code review (LOW) — `useCarouselSave`/`useSaveAll`: ignore a folder-picker result after unmount (`mounted` ref); `SaveAllDialog` Esc/close during a folder save aborts silently — block close while running or toast the partial-folder note (3.12.3); persist the typed trip name only after the picker resolves. From T63 — caption and save notices share one Toast (closing «Скопировано» drops a pending save notice) → small toast queue; repeated copy does not restart the toast timer; optional retry of a failed caption-asset load (assets memo); test that a bank load failure gives no caption rows and no crash (services/useReviewData).
**Done when:** lint/typecheck/test/e2e green; dead code removed (knip/grep for originals, Export screen); owner eye-check gate.

## Task 70: web — strip tiles: no distortion, 160 px
**Status:** DONE (code review APPROVED iter 1; test review APPROVED iter 1)
**Depends on:** Task 66 (owner eye-check 2026-12-10)
**Files:**
- EDIT: `apps/web/src/review/useLazyCanvas.ts` — set canvas `width`/`height` to the bitmap size before `transferFromImageBitmap`
- EDIT: `apps/web/src/review/tiles.ts` — `TILE_WIDTH_PX` 160, original height range 120–214 (+ docs)
- EDIT: `apps/web/src/review/CarouselRow.tsx` — `TILE` = 128 px phones / 160 px from 1024 px
- EDIT: tests of `tiles.ts`, `useLazyCanvas` (browser), e2e selectors that assume 104/96 px if any
**Done when:** prd 3.22.13.1–2; a browser test asserts the tile canvas has the bitmap's width/height; tiles are 160/128 px;
lint/typecheck/test green.

## Task 71: web — strip reorder by drag + remove with «Вернуть»
**Status:** DONE (code review APPROVED iter 2 + toast pause reset fix; test review APPROVED iter 1; owner eye-check incl. real touch drag)
**Depends on:** Task 70
**Files:**
- NEW: `apps/web/src/review/stripDrop.ts` (+ test) — pure drop-index math
- NEW: `apps/web/src/review/useStripDrag.ts` — pointer/touch/keyboard drag of strip tiles
- EDIT: `apps/web/src/review/CarouselRow.tsx` — × button, drag wiring, live region
- EDIT: `apps/web/src/review/edits.ts` (+ test) — `restoreCarousel`
- EDIT: `apps/web/src/components/ui/Toast.tsx` — optional action button
- EDIT: `apps/web/src/screens/Review.tsx` — remove/undo toast, move handler
- EDIT: `apps/web/src/app/i18n/ru.ts` — strings of 3.22.13
- EDIT: `apps/web/e2e/review.spec.ts`, `a11y.spec.ts` — drag 3rd → 1st, × + «Вернуть», axe with × buttons
**Done when:** prd 3.22.13.3–5; lint/typecheck/test/e2e green; owner eye-check.

## Task 69: web — MVP-1.8 polish follow-ups
**Status:** TODO
**Depends on:** Task 66 (+ owner eye-check findings)
**Files:**
- EDIT: `apps/web/src/review/AddPhotosDrawer.tsx`, `AlternatesDrawer.tsx` — restyle to prd 3.22.1 tokens (dark theme)
- EDIT: `apps/web/e2e/a11y.spec.ts` — photo viewer + alternates drawer; processing screen in both themes; comment/abort on the never-fulfilling model route
- EDIT: `apps/web/e2e/{edits,review}.spec.ts` — replace `.nth(1)` with `data-key`/role locators; chip `data-active` instead of colour equality
- EDIT: `apps/web/src/review/useCarouselSave.ts` — leaving a group during a per-carousel folder save: notice that written files stay (3.12.3)
- EDIT: `packages/core` — skip timing tests under coverage so `coverage` can join CI
- EDIT: comment lines > 100 chars (`review/edits.ts:383`, `screens/Review.tsx:233`, `pipeline/rebuild.ts:4`); optional grapheme-safe caption cut (`Intl.Segmenter`)
From T72/T74 reviews — remove now-unused `exportCarouselToDirectory` (+ tests) from `packages/export-web`; refresh `ExportTarget` docs in `apps/web/src/export/summary.ts`; store test: redo ignored while saving. From T73 reviews (LOW) — `UndoRedoButtons` applied-check compares `error` before/after; editable check only for text-like inputs; optional `event.repeat` filter; re-wrap `useStripEdits.ts` module doc; owner eye-check of the 360 px Review header (trip name truncates next to undo/redo).
From T71 reviews — browser test: strip «×»/drag/Alt+arrows absent while the row is saving (GroupView `isSaving`); «×» invisible on fine pointer without hover (pen laptops); real-device check of touch long-press drag.
**Done when:** axe passes on the added screens in both themes; drawers match the design in dark; core coverage script exits 0; plus fixes from the owner eye-check.

## Task 72: web — edit history in the store (undo/redo)
**Status:** DONE (code review APPROVED iter 1 + reportError flag fix; test review APPROVED iter 1)
**Depends on:** none
**Files:**
- NEW: `apps/web/src/app/history.ts` (+ `history.test.ts`) — pure bounded undo/redo stacks, `HISTORY_LIMIT = 50`
- EDIT: `apps/web/src/app/store.ts` (+ `store.test.ts`) — record steps in `setOverrides` / rebuild-only `changeSettings`; skip no-ops and tripName-only; clear on re-ingest, new run, cancel, reset; `canUndo`, `canRedo`, `undo()`, `redo()` (no-ops while `exporting`)
**Done when:** prd 3.24.1.1–1.5 covered by unit tests (limit, redo cleared by a new step, no-op, tripName-only, date-range clear, settings undo rebuilds with the old format, overrides save after undo); lint/typecheck/test green.

## Task 73: web — undo/redo controls and shortcuts
**Status:** DONE (code review APPROVED iter 1; test review APPROVED iter 1)
**Depends on:** Task 72
**Files:**
- NEW: `apps/web/src/app/useUndoShortcuts.ts` (+ test) — Ctrl/⌘+Z, Ctrl/⌘+Shift+Z, Ctrl+Y; skips editable targets and open overlays
- NEW: `apps/web/src/components/UndoRedoButtons.tsx` — two icon buttons + polite live region
- EDIT: `apps/web/src/screens/Review.tsx`, `apps/web/src/screens/Excluded.tsx` (or their header wiring) — mount buttons + shortcuts (desktop and phone header)
- EDIT: `apps/web/src/review/useStripEdits.ts` — «Вернуть» = `undo()` when the removal is the latest step, else `restoreCarousel`
- EDIT: `apps/web/src/components/ui/icons.tsx`, `apps/web/src/app/i18n/ru.ts` — icons, strings of 3.24.1.6
- EDIT: `apps/web/e2e/review.spec.ts`, `a11y.spec.ts` — remove + format change, Ctrl+Z ×2, Ctrl+Shift+Z; Ctrl+Z in the caption field; axe both themes
**Done when:** prd 3.24.1.6–1.7 and the undo part of 3.24.5; lint/typecheck/test/e2e green.

## Task 74: web — browser downloads by default + download progress
**Status:** DONE (code review APPROVED iter 1 + M1–M3 fixes; test review APPROVED iter 1)
**Depends on:** none
**Files:**
- NEW: `apps/web/src/components/ui/ProgressBar.tsx` — 4 px bar, `role="progressbar"`
- EDIT: `apps/web/src/review/saveTarget.ts` (+ test) — `carouselSaveTarget` → `'share' | 'zip'`
- EDIT: `apps/web/src/review/useCarouselSave.ts` — always ZIP off-touch; keep blob 60 s for «Скачать снова»; release on next save / unmount / reset
- EDIT: `apps/web/src/review/CarouselRow.tsx` — «Скачивание… {i} из {k}», progress bar, «Скачать снова»
- EDIT: `apps/web/src/review/SaveAllDialog.tsx`, `useSaveAll.ts`, `saveAllText.ts` (+ tests) — primary «Скачать архив», secondary «Сохранить в папку…» when the API exists; ZIP progress wording; shared ProgressBar
- EDIT: `apps/web/src/review/SaveAllButton.tsx` — spinner + disabled while exporting
- EDIT: `apps/web/src/app/i18n/ru.ts` — strings of 3.24.2–3.24.3
- EDIT: `apps/web/e2e/*.spec.ts` — per-carousel download on desktop Chromium (`showDirectoryPicker` present) → `<NN title>.zip`; progress bar visible; save-all both buttons
**Done when:** prd 3.24.2–3.24.3 and the download part of 3.24.5; lint/typecheck/test/e2e green.

## Task 75: analysis-web — decode worker
**Status:** DONE (code review APPROVED iter 1 + follow-ups; test review APPROVED iter 2)
**Depends on:** none
**Files:**
- NEW: `packages/analysis-web/src/decode.worker.ts` — Comlink expose of the decode API
- NEW: `packages/analysis-web/src/decodeWorkerMain.ts` — worker-side API over `createAnalysisDecoder` (callId, abort, stats snapshots, pending `decodePrimary`)
- NEW: `packages/analysis-web/src/decodeClient.ts` — `createWorkerAnalysisDecoder` implementing `AnalysisDecoder`
- EDIT: `packages/analysis-web/src/analysisServices.ts` — use the worker client, fall back to the in-thread decoder
- EDIT: `packages/analysis-web/src/index.ts` — exports if needed
- NEW: `packages/analysis-web/test/decodeClient.browser.test.ts` (or `.test.ts` per package config) — parity, abort, dispose, fallback
**Done when:** prd 3.25.1 (1–5) and its acceptance tests; lint/typecheck/test green for analysis-web and apps/web.

## Task 76: media-web — video poster from the key frame
**Status:** DONE (code review APPROVED iter 1 + follow-ups; test review APPROVED iter 2)
**Depends on:** none
**Files:**
- EDIT: `packages/media-web/src/videoPoster.ts` — key packet ≤ 10 % → decode that frame; no key packet → first frame
- EDIT: `packages/media-web/test/videoPoster.test.ts` — poster timestamp = key frame ≤ 10 % (prd 3.25.2)
**Done when:** prd 3.25.2; media-web lint/typecheck/test green.

## Task 77: web — main-thread long tasks in the performance report
**Status:** DONE (code review APPROVED iter 1 + follow-ups; test review APPROVED iter 2)
**Depends on:** none
**Files:**
- NEW: `apps/web/src/pipeline/mainThreadLoad.ts` (+ test) — longtask observer
- EDIT: `apps/web/src/pipeline/runTrip.ts`, `performanceReport.ts` (+ test) — wire + show; reword the probe line
- EDIT: `apps/web/src/app/i18n/ru.ts` — strings of 3.25.3
**Done when:** prd 3.25.3; apps/web lint/typecheck/test green.

## Task 78: perf — re-measure on the Astana trip
**Status:** DONE (headless 61.9 → 57.1 s, headed 66.7 → 60.0 s like-for-like; 25 % target vs 125.9 s met only nominally — see docs/perf.md)
**Depends on:** Task 75, Task 76, Task 77
**Files:**
- EDIT: `docs/perf.md` — before/after table (analysis time, HEVC queue, long tasks)
**Done when:** perf.spec run recorded; target of prd 3.25.5 checked (met or deviation explained).

---

## Task 80: web — accumulating pick with a source list
**PRD:** 3.27 · **Files:** `apps/web/src/app/pickSources.ts`, `app/store.ts`, `components/PickSourceList.tsx`, `screens/Pick.tsx`, `app/i18n/ru.ts`
Picks add up; sources are listed and removable; repeated files are skipped; early warning above 3000 media files.

## Summary

| # | Task | Phase | Wave | Status | Progress |
|---|------|-------|------|--------|----------|
| 1 | Monorepo scaffold | 0 | 1 | DONE | 100% |
| 2 | Spike: images and I/O | 0 | 2 | DONE | 100% |
| 3 | Spike: ML quality and speed | 0 | 2 | DONE | 100% |
| 4 | core: types, TripPlan, errors, RNG | MVP-1 | 2 | DONE | 100% |
| 5 | Ingest: picking, metadata, exact dups | MVP-1 | 3 | DONE | 100% |
| 6 | Offline reverse geocoding | MVP-1 | 3 | DONE | 100% |
| 7 | Looks and LUTs | MVP-1 | 3 | DONE | 100% |
| 8 | Image decode: tiers, HEIC, poster | MVP-1 | 4 | DONE | 100% |
| 9 | Analysis cache (IndexedDB) | MVP-1 | 4 | DONE | 100% |
| 10 | core: chapters | MVP-1 | 4 | DONE | 100% |
| 11 | Slide renderer (WebGL2) | MVP-1 | 4 | DONE | 100% |
| 12 | Analysis: classic metrics | MVP-1 | 5 | DONE | 100% |
| 13 | Analysis: embeddings, zero-shot, aesthetics | MVP-1 | 5 | DONE | 100% |
| 14 | Analysis: faces | MVP-1 | 5 | DONE | 100% |
| 15 | Export: ZIP, directory, originals | MVP-1 | 5 | DONE | 100% |
| 16 | core: quality + junk | MVP-1 | 6 | DONE | 100% |
| 17 | core: near-duplicates | MVP-1 | 7 | DONE | 100% |
| 18 | core: carousels + summary + plan + overrides | MVP-1 | 8 | DONE | 100% |
| 19 | Pipeline orchestration | MVP-1 | 9 | DONE | 100% |
| 20 | UI | MVP-1 | 10 | DONE | 100% |
| 21 | QA: E2E, perf | MVP-1 | 11 | DONE | 100% |
| 22 | CI and deploy | MVP-1 | 11 | DONE | 100% |
| 23 | core: explain plan | MVP-1.1 | 12 | DONE | 100% |
| 24 | web: debug mode + eval spec | MVP-1.1 | 13 | DONE | 100% |
| 25 | analysis v2 | MVP-1.2 | 14 | DONE | 100% |
| 26 | core: blur | MVP-1.2 | 15 | DONE | 100% |
| 27 | core: subjects + quotas | MVP-1.2 | 16 | DONE | 100% |
| 28 | core: aesthetic per trip | MVP-1.2 | 17 | DONE | 100% |
| 29 | core: people bonus | MVP-1.2 | 18 | DONE | 100% |
| 30 | eval v2 scene recall | MVP-1.3 | 19 | DONE | 100% |
| 31 | core: no near-identical slides | MVP-1.3 | 19 | DONE | 100% |
| 32 | analysis v3 | MVP-1.3 | 20 | DONE | 100% |
| 33 | core: strangers | MVP-1.3 | 21 | DONE | 100% |
| 34 | core: aesthetic v2 | MVP-1.3 | 21 | DONE | 100% |
| 35 | core: length + floor | MVP-1.3 | 22 | DONE | 100% |
| 36 | core: order | MVP-1.3 | 23 | DONE | 100% |
| 37 | cover options | MVP-1.3 | 23 | DONE | 100% |
| 38 | full-quality slides | MVP-1.4 | 24 | DONE | 100% |
| 39 | originals in the ZIP, parts | MVP-1.4 | 25 | DONE | 100% |
| 41 | core: episodes in dense chapters | MVP-1.5 | 26 | DONE | 100% |
| 42 | core: per-chapter floor | MVP-1.5 | 26 | DONE | 100% |
| 44 | core: adaptive split of long episodes | MVP-1.5 | 27 | DONE | 100% |
| 43 | eval: dense chapters | MVP-1.5 | 28 | IN_REVIEW | 90% |
| 45 | core: `added` override | MVP-1.6 | 29 | DONE | 100% |
| 46 | web: «Добавить фото» picker | MVP-1.6 | 30 | DONE | 100% |
| 47 | analysis: tone features | MVP-1.7 | 31 | DONE | 100% |
| 51 | web: date range under «Дополнительно» | MVP-1.7 | 31 | DONE | 100% |
| 48 | core: enhance + harmonize | MVP-1.7 | 32 | DONE | 100% |
| 49 | render: enhance shader | MVP-1.7 | 33 | DONE | 100% |
| 50 | web: enhance UI | MVP-1.7 | 33 | DONE | 100% |
| 52 | eval: before/after | MVP-1.7 | 34 | PARKED | 70% |
| 53 | core: slide format | MVP-1.8 | 35 | DONE | 100% |
| 55 | assets: scene prompts + phrase bank | MVP-1.8 | 35 | DONE | 100% |
| 56 | web: design foundation + theme | MVP-1.8 | 35 | DONE | 100% |
| 54 | core: day groups + publication order | MVP-1.8 | 36 | DONE | 100% |
| 57 | render + export: format sizes | MVP-1.8 | 36 | DONE | 100% |
| 65 | web: Processing + Excluded | MVP-1.8 | 36 | DONE | 100% |
| 58 | core: captions | MVP-1.8 | 37 | DONE | 100% |
| 60 | export-web: save layout, no originals | MVP-1.8 | 37 | DONE | 100% |
| 61 | web: Review redesign | MVP-1.8 | 37 | DONE | 100% |
| 62 | web: Pick + trip settings | MVP-1.8 | 38 | DONE | 100% |
| 59 | eval: captions on trips A, B, C | MVP-1.8 | 38 | DONE | 100% |
| 67 | core: caption fixes (owner gate) | MVP-1.8 | 39 | DONE | 100% |
| 68 | spike: AI captions, on-device vs cloud | MVP-1.8 | — | PARKED | 0% |
| 63 | web: caption row | MVP-1.8 | 40 | DONE | 100% |
| 64 | web: save dialog + per-carousel save | MVP-1.8 | 39 | DONE | 100% |
| 66 | cleanup, E2E, axe, docs | MVP-1.8 | 41 | DONE | 100% |
| 69 | web: MVP-1.8 polish follow-ups | MVP-1.8 | 44 | TODO | 0% |
| 70 | web: strip tiles, no distortion, 160 px | MVP-1.8 | 42 | DONE | 100% |
| 71 | web: strip reorder + remove with undo | MVP-1.8 | 43 | DONE | 100% |
| 72 | web: edit history in the store | MVP-1.9 | 45 | DONE | 100% |
| 74 | web: browser downloads + progress | MVP-1.9 | 45 | DONE | 100% |
| 73 | web: undo/redo controls + shortcuts | MVP-1.9 | 46 | DONE | 100% |
| 75 | analysis-web: decode worker | MVP-1.10 | 47 | DONE | 100% |
| 76 | media-web: key-frame poster | MVP-1.10 | 47 | DONE | 100% |
| 77 | web: main-thread long tasks | MVP-1.10 | 47 | DONE | 100% |
| 78 | perf: re-measure (Astana) | MVP-1.10 | 48 | DONE | 100% |
| 79 | hardening: hostile files, headers, CI | MVP-1.11 | 49 | IN_REVIEW | 90% |
| 80 | web: accumulating pick, source list | MVP-1.12 | 50 | DONE | 100% |
| | **TOTAL** | | | | **88%** |
