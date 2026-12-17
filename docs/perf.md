# Performance — prd §5 on the reference trip (T21)

Measured by `apps/web/e2e/perf.spec.ts` (opt-in, never in CI):

```
pnpm --filter @trip-pack/web build && pnpm --filter @trip-pack/web preview --port 4173 --strictPort
PERF_TRIP_DIR=<trip folder> npx playwright test apps/web/e2e/perf.spec.ts
```

The spec picks the folder through the folder input (read-only), runs the pipeline with a cold
cache, rebuilds 5 times («Подобрать другие кадры» in the trip settings popover, prd 3.22.6.5), saves the carousels as ZIP, reloads and picks the same
folder again (cache). It prints a JSON with numbers only (no file names, places or coordinates).
Headless Chromium uses software WebGL (SwiftShader) unless the GPU is enabled; the spec passes
`--enable-gpu --use-angle=d3d11` (Windows) by default (`PERF_GPU=0` to measure the software path).

## Local timing report

Open the app with `?debug=1`, process a folder and inspect `window.__tripPackDebug().timings`
on the review screen. Only the timing section is free of file names and photo features.
The complete debug download includes private information.

For a local cold run set `PERF_TRIP_DIR` and `PERF_ANALYSIS_ONLY=1` when running
`npx playwright test apps/web/e2e/perf.spec.ts`. The test stops at review and attaches
`analysis-timings.json`. Compare `elapsedMs` on the same device and folder. The
`runtime.heicPaths` counters show successful primary decodes by backend, excluding
embedded thumbnails. `runtime.clipThreads` reports the configured WASM thread count.
Task durations overlap and include queue time, so their sum can exceed elapsed time.

### Local HEIC experiment

Chromium on Windows with D3D11, WebCodecs HEVC and four WASM threads for CLIP.
Synthetic 4032 × 3024 grids used 48 tiles from six repeating patterns and distinct
224 × 168 thumbnails. Timings cover `runTrip` through planning, excluding fixture creation.
On 96 files, disabling adjacent reads, concurrent primary decode and delayed face worker
growth took 13.42 s. Enabling all three took 10.94 s with matching feature checksums.
This was one paired run. With all three enabled, 1,421 files took 123.21 s including
121.38 s of analysis. Both tiers processed every file with zero cache hits and zero errors.
Real photos, especially groups with faces and files without thumbnails, need separate measurements.

### CLIP thread budget

On a 12-logical-processor Windows machine in Chromium, the shipped int8 model took
44.84 ms per inference with four WASM threads and 42.00 ms with six. Each configuration
ran twice in opposite order, with 16 warmups and 64 measured calls per run on 16 synthetic
inputs. All 512 output components matched exactly. Eight threads averaged 42.51 ms.
Fixing graph dimensions and disabling spinning showed no consistent benefit.

Cold runs of 160 synthetic 1600 × 1200 JPEG files with the full pipeline took
11.625, 11.323, 11.290 and 11.586 seconds at 4, 6, 6 and 4 threads respectively.
Feature checksums matched. These tests predate any real-folder comparison.
The six-thread setting applies from 12 logical processors upward with cross-origin
isolation. The pixel cache includes the thread count in its key.

- `prepareMs` covers import, exact duplicates and concurrent browser checks.
- `analysisMs` covers cache lookup, model startup, decoding and analysis.
- `waitForPlanMs` covers remaining waits for saved edits and the geography dataset.
- `planMs` includes near-duplicate grouping, scoring and carousel assembly.
- `tasks` reports calls, total latency and maximum latency per operation in milliseconds.
  Calls include queueing and can overlap. Use `totalMs` at the top level for elapsed time.
- `pixelCacheHits` counts CLIP results reused by matching decoded pixels, including posters.
  These are separate from `stats.fromCache`, which counts complete item hits before decoding.

CLIP vectors are keyed by analysis version, model identity and checksum, thread count, image
dimensions and SHA-256 of all decoded tier-1 pixels. The auxiliary cache stores no source bytes.
On a visible page with a fine pointer, at least 8 reported GiB of device memory and 8 logical
cores, one healthy CLIP worker can remain idle for 20 seconds. Hiding the page clears it.
Use a fresh browser context to measure a cold run.

## Environment

| | |
|---|---|
| Date | 2026-12-06 |
| OS | Windows 11 Home 23H2 (10.0.22631) |
| CPU / RAM | 12 logical cores (AMD Ryzen APU), 16 GB |
| GPU | AMD Radeon integrated (ANGLE D3D11) |
| Browser | Chromium 159.0.8154.6 headless (Playwright 1.65.2), production build via `vite preview` |
| Models | shipped CLIP B/32 (split parts), MediaPipe face models — no `E_MODEL_LOAD_FAILED` |

Reference set: the owner's real trip (`fixtures/private/trip/`, git-ignored): 568 files, 4.9 GB —
416 photos (388 HEIC, 23 JPEG, 5 PNG), 148 MOV videos, 4 DNG (unsupported, skipped). Result:
7 chapters, 7 carousels / 60 slides at carousel size 10. HEIC is decoded by libheif (wasm):
Chrome on Windows has no native HEIC.

## Results (GPU enabled)

| prd §5 target | Measured | Status |
|---|---|---|
| Full analysis, 1000 photos ≤ 5 min | 65 s for 416 photos + 148 videos → ≈ 157 s per 1000 photos (linear extrapolation) | met |
| Re-open (cache) ≤ 20 s to review | 2.0 s (no analysis worker or model loaded) | met |
| Rebuild ≤ 2 s | 10–16 ms (first one 92 ms) | met |
| Export 10 × 10 ≤ 60 s | 7.6 s for 60 slides → ≈ 12.6 s per 100 slides | met |
| Peak memory ≤ 1.5 GB desktop | renderer (page + all workers) 1.36 GB; all browser processes 1.89 GB (renderer + GPU 0.55 GB + browser 0.13 GB) during analysis | **deviation** (see below) |

Memory by phase (peak private bytes per Chromium process type, MiB):

| Phase | renderer | GPU | browser | total | main-thread JS heap |
|---|---|---|---|---|---|
| Analysis (cold) | 1364 | 549 | 129 | 1893 | 24 |
| Rebuild + export | 543 | 586 | 178 | 1141 | 19 |
| Re-open (cache) | 194 | 426 | 139 | 776 | 20 |

`performance.measureUserAgentSpecificMemory()` reported nothing usable in headless Chromium
(0), so worker heaps are only visible through the renderer process total.

Software WebGL (headless default, SwiftShader; first run, older sampler): analysis 234 s
(≈ 560 s per 1000 photos), export 39.7 s for 64 slides (≈ 62 s per 100 slides), re-open 2.2 s,
rebuild 12–29 ms. Machines without GPU acceleration in Chrome would miss the analysis and export
targets.

## Deviations and plan

1. **Peak memory, analysis phase.** Renderer 1.36 GB alone is under 1.5 GB, but the browser
   total (with the GPU process) is 1.89 GB. Unknown yet whether it is a fixed cost (ORT wasm heap
   with the 88 MB model and its threads, MediaPipe, a libheif heap per metrics/HEIC worker, decoded
   12 MP HEIC frames in flight) or grows with the trip size. Plan (new sub-task):
   - run the perf spec on 100 / 400 / 1000-photo subsets to separate fixed and per-item cost;
   - cap concurrent full-size HEIC decodes (each 12 MP frame ≈ 48 MB RGBA) and check that
     `ImageBitmap`s / wasm buffers are released per item; consider a smaller libheif pool;
   - measure per-worker heaps in headed Chrome (`measureUserAgentSpecificMemory`, DevTools memory);
   - decide whether the prd target means the renderer (tab) or all processes; Chrome's task
     manager "memory footprint" of the tab is the usual user-visible number.
2. **No GPU acceleration** (software WebGL): analysis ≈ 2× and export ≈ 5× slower; export just
   misses 60 s per 100 slides. Plan: detect a software renderer (`UNMASKED_RENDERER_WEBGL`
   contains "SwiftShader") and show the expected-time hint; consider a 2D-canvas path for
   plain crops.
3. **1000-photo target is extrapolated** from 416 photos (the reference set is the only real trip
   available). Re-measure on a ≥ 1000-photo trip before launch.
4. The export target was measured on 7 carousels / 60 slides and normalized to 100 slides.

## App changes made for the targets (T21)

- Progress store updates throttled to ≈ 10/s (`apps/web/src/app/progress.ts` `throttleProgress`);
  stage changes are applied at once.
- Main bundle 1021 KB → 397 KB (minified): `runTrip`, the analysis services module and the
  result screens (review, excluded, export, about) are loaded with dynamic `import()`.

## Re-run after MVP-1.4 full-quality slides (T38/T39, 2026-12-08)

Same machine and spec (GPU enabled), trip A (832 photos / 172 videos, analysis v3 with SFace), carousel size 10; the spec
unticks «Оригиналы по папкам глав» so only the slides are measured (prd §5).

| | Value | prd target | Status |
|---|---|---|---|
| Export, full-quality slides (up to 2160×2700, q 0.95) | 16.8 s for 9 carousels / 84 slides → ≈ 20 s per 100 slides | ≤ 180 s (3.17.1) | met (≈ 1.6× the 1080 run) |
| Peak memory, rebuild + export | renderer 586 MiB, GPU 1018 MiB, total 1613 MiB | ≤ 1.5 GB | renderer met; GPU process doubled (larger canvases) |
| Peak memory, cold analysis | renderer 2229 MiB, total 2709 MiB | ≤ 1.5 GB | **deviation**: was 1364 MiB on the T21 trip (568 files, analysis v2); grown with analysis v3 (SFace in the faces worker) and the larger trip — follow-up T40 |


## Enhance shader cost (T49, prd 3.20.8, 2026-12-08)

Render-only bench `pnpm --filter @trip-pack/render-web test:perf` (`packages/render-web/test/perf.test.ts`):
one synthetic 4032×3024 source, landscape crop slide at 2160×2700, look `film`, `renderToJpeg` per slide
(upload + mipmaps + passes + JPEG q 0.95 encode), median of 20 runs (6 on SwiftShader) after 2 warm-ups.
"Before" = the same bench on the pre-T49 renderer (WB gains on gamma-encoded values only, other params ignored).
Machine: AMD Ryzen 5 5600H with Radeon Graphics, Windows 11, HeadlessChrome 159 (Playwright).

| Colour | GPU (ANGLE D3D11) before → after | SwiftShader before → after |
|---|---|---|
| identity (enhance off) | 86–88 → 84–88 ms | 417–439 → 380 ms |
| WB gains only | 87–90 → 84–89 ms | 437–469 → 438 ms |
| WB, levels, gamma, contrast, vibrance | 94–102 → 99–102 ms | 454–462 → 580 ms |
| everything incl. shadows/highlights (luma base pass) | 101–104 → 103–105 ms | 458–461 → 625 ms (+36 %) |

- GPU: the enhance passes are within run-to-run noise (≤ ≈ 2 % of the slide render + encode), so the prd 3.20.8
  target (export +≤ 15 %) is met; the luma base pass alone is ≈ 3–4 ms at 2160×2700.
- The differences between rows (both columns) come from the image content (JPEG encode of a contrastier picture), not
  from the shader.
- First render of a new step combination compiles its shader variant: ≈ 15–35 ms on D3D11 (≤ 32 compose + 4 base
  variants per renderer, usually a handful).
- **Software WebGL (SwiftShader):** the full enhance costs +36 % of the slide render (gamma `pow`, contrast `exp`,
  local tone). Steps with identity parameters are compiled out, so enhance-off slides are cheaper than before. This
  adds to deviation 2 above (no GPU acceleration); not tuned further.

## MVP-1.10 decode worker + key-frame posters (T75–T78, prd 3.25, 2026-12-17)

Trip: Astana (416 photos, 148 HEVC videos; 388 HEIC via WebCodecs), cold cache, `perf.spec` with `PERF_ANALYSIS_ONLY=1`,
Playwright Chromium with GPU (`--enable-gpu --use-angle=d3d11`), AMD Ryzen 5 5600H (6 cores / 12 threads), Windows 11.
"Before" = the same build with the decode worker forced off (in-thread fallback) and the exact 10 % poster frame
(two temporary one-line edits, reverted after the run).

| | Headless before → after | Headed before → after |
|---|---|---|
| Analysis | 61.9 → **57.1 s** (−8 %) | 66.7 → **60.0 s** (−10 %) |
| Decode backend | thread → worker | thread → worker |
| HEVC queue: waits / total wait | 326 / 24.4 s → 115 / 6.1 s | 326 / 28.5 s → 158 / 9.3 s |
| Video posters (sum of 148) | 19.9 s → 7.0 s; max decode 421 → 76 ms | 22.2 s → 6.9 s |
| HEIC decode calls (sum, incl. waits) | 76.0 → 77.2 s | 85.8 → 86.5 s |
| CLIP worker busy | 46.1 → 44.4 s | 49.1 → 44.7 s |
| Faces: busy / queue wait (2 workers) | 40.1 / 9.1 → 41.4 / 7.7 s | 43.8 / 8.7 → 43.2 / 10.5 s |
| Main-thread long tasks | 2, 136 ms | 1–2, ≈ 0.1 s |

- The owner's in-app run (own Chrome, 2026-12-17) took **125.9 s** with 170 s summed HEVC waits; on this harness the
  same code took 62–67 s. The difference is the environment (the owner's browser session), not the code; the harness
  main thread stays almost idle (≤ 2 long tasks), so the main-thread effect measured by the bench (80 → 203 ms/file
  under load) shows up here only partly. prd 3.25.5 target (≥ 25 % vs 125.9 s) is met nominally (57.1 s) but **not** on
  a like-for-like run (−8…−10 %). Confirm with a run in the owner's Chrome (the report now shows «Декодирование ·
  отдельный поток» and the main-thread line).
- New bottleneck: the single CLIP worker is busy 44 s of 57 s (≈ 73 ms/frame ONNX on WASM, 6 threads) plus 4 s model
  start; faces are next (41 s on 2 workers). Next step candidates: ONNX WebGPU EP for CLIP, overlapping model start with
  ingest, CLIP threads vs metrics/faces workers on 12 logical cores.

## After the T79 hardening (2026-12-17)

Trip C (416 photos, 148 videos, 4965 MB), headless Chromium 159, one run: analysis 58.9 s (57.1 s after MVP-1.10), re-open 1.5 s,
rebuild 19–25 ms, export 93 slides in 16.3 s, no warnings. Photo metadata is identical to the previous reader
for all 416 photos; no photo or video was excluded as unsupported.
