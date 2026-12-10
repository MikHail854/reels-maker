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
