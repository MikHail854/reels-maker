# Spike T2: images and I/O throughput

Status: tool ready. A synthetic baseline was measured headlessly on desktop Chromium/Edge, and the real trip set
(568 files) was measured on Windows in Chromium 159 (headless), Edge 158 and Chrome 158 (headed) — see "Real-set run (2026-12-04)".
Not done yet: Safari, Firefox and mobile. Verdict: TBD (at the gate).

## Purpose

This spike gives measured answers to the planning §3 questions that depend on images and I/O:

1. Are embedded thumbnails good enough as tier-1 input (prd 3.2.1)?
2. Which HEIC path to use in Chrome: libheif speed, or tier 1 via the thumbnail only, or a "best in Safari" note (prd 3.2.4)?
3. Does directory export work in Safari and Firefox, or is it ZIP only (prd 3.12, §5)?
4. Is the analysis/export throughput target realistic: 1000 photos ≤ 5 min, 100 slides ≤ 60 s, ≤ 1.5 GB peak memory (prd §5)?

The page is `spikes/images/`. It is throwaway code, not imported by anything.

## How to run

```
npx -y pnpm@10.34.9 --filter @trip-pack/spike-images dev            # http://localhost:5174 (COOP/COEP on)
npx -y pnpm@10.34.9 --filter @trip-pack/spike-images headless        # synthetic baseline in Playwright Chromium
cd spikes/images && node run-headless.ts msedge 100                   # …or in the installed Edge / Chrome (channel)
```

`run-headless.ts` writes `spikes/images/results/synthetic-<browser>-<date>.{json,md}`. The folder is git-ignored.
Plain `chromium` needs a one-time `npx -y pnpm@10.34.9 exec playwright install chromium`.
`node run-headless.ts` runs TypeScript directly through Node's built-in type stripping, which needs **Node ≥ 22.18**.
The repo minimum is 22.12. With an older Node, use the `dev` page and click "Run synthetic" instead.

### Real trip set (product owner)

Automated (Windows, desktop browsers): `cd spikes/images && node run-real.ts <chromium|msedge|chrome> <folder> <outDir> [--headed]`,
e.g. `node run-real.ts msedge ../../fixtures/private/trip ../../fixtures/private/results --headed`.
It writes `images-<channel>.{md,json}` (aggregates only) and `images-<channel>-memory.txt`: the peak private bytes / working set of the
launched browser's whole process tree (all descendants of the browser processes started by the script; the user's own browser is not counted),
sampled every 2 s via `Win32_Process`, overall and per bench phase. The script uses `chromium.launch` on purpose: with
`launchServer` + `connect`, Playwright copies every file given to `setInputFiles` into `%TEMP%\playwright-artifacts-*` (a full copy of the trip).

Manual (any browser):

1. Put the trip (~1000 photos and videos, as exported from the phones/cameras) into `fixtures/private/trip/`.
   The folder is git-ignored. Never commit it.
2. Start `dev` and open `http://localhost:5174` in the browser under test.
3. **1. Input:** under "Folder", choose `fixtures/private/trip`. On browsers without folder picking (iOS Safari), use "Files" multi-select.
4. **2. Options:** keep the defaults. Defaults: workers = min(4, cores − 1), sample limit 0 = all files, 30 full-size decodes per type.
   On mobile, set the sample limit to 500 (prd §5). On iOS, also run once with **Workers = 1**:
   iOS processes files sequentially (pool size 1) because of the tab memory limit.
5. Click **Run on selected files**. Leave the tab in the foreground. The run takes a few minutes.
6. To capture the real peak memory, keep the browser task manager open during the run and note the tab's maximum
   (Chrome/Edge: Shift+Esc → "Memory footprint" of the tab plus its dedicated workers).
   The page's own memory numbers miss decoded images and GPU memory (see the notes on memory below).
7. **Directory write test** (Chromium only): click it and pick an empty scratch folder **outside the trip folder**, for example `fixtures/private/out`.
   - "Originals to copy" counts photos **and videos** in selection order, so 50 files can be several GB.
     Lower it, or check the free disk space first.
   - The test creates a **new** subfolder `trip-pack-spike-<timestamp>` (or `… (2)` if that name exists).
   - It writes `carousels.zip` and `jpegs/` (100 slides) into that subfolder.
   - It also copies the first N originals into `originals/`. It reads them as streams and renames them `original-0001.ext`.
   - It does not touch anything outside that subfolder. Delete the subfolder by hand afterwards.
8. Click **Download results Markdown** (and JSON). These files hold aggregates only: counts, p50/p95, sizes and percentages.
   They have no file names, coordinates or pixels. Paste the Markdown under "Raw results" below, one block per browser/device.
9. Repeat in Edge, Firefox and Safari (macOS), and on Android Chrome and iOS Safari (≤ 500 files).

**Mobile access.** `crypto.subtle`, `showDirectoryPicker` and cross-origin isolation need a secure context
(`https://` or `localhost`):
- **Android:** connect USB and open `chrome://inspect` → Port forwarding `5174 → localhost:5174`. Then open `http://localhost:5174` on the phone.
- **iOS:** needs HTTPS (see the open question in the T2 report). Options:
  - serve `vite build` output from any static HTTPS host with the COOP/COEP headers. The page sends nothing anywhere.
  - or add `@vitejs/plugin-basic-ssl` to the spike (needs approval for the dependency) and run `dev -- --host`.

## What is measured

All per-file work runs in a Comlink worker pool, one task per worker at a time (prd 3.13).
Per-file ms are measured under that concurrency.
- **est. group files/s** = workers × 1000 / mean ms of that group (e.g. HEIC only). Use it for per-format decisions.
- **bench files/s** and **bench MB/s** = wall-clock throughput of the whole bench, all groups together.
- If a worker crashes (`error`/`messageerror`) or one task exceeds 180 s, the worker is replaced. The file counts as failed with
  `WorkerCrash`, and the run continues. `workerCrashes` in the extrapolation table counts these.

| Bench | What | PRD |
|---|---|---|
| `hash` | size + SHA-256 of the first and last 64 KB | 3.1.4 |
| `exif` | exifr `pick` (DateTimeOriginal, OffsetTimeOriginal, GPS, Make/Model, Orientation). Facts are presence only. | 3.1.5 |
| `thumb` | `exifr.thumbnail()` extract + decode. Facts: presence, long side, ≥ 160 px, KB, whether the thumbnail needs the EXIF orientation applied by us, aspect mismatch (letterboxed thumbnails). For HEIC: an ISO-BMFF `iref/thmb` parse gives the thumbnail item size and codec. | 3.2.1 |
| `decode256` / `decode256low` / `decode512` | `createImageBitmap(file, {resizeWidth/Height, resizeQuality:'medium'` (`'low'` for `decode256low`)`, imageOrientation:'from-image'})`. Then a 1×1 draw + `getImageData` (`touchMs`, forces pixels) and a full canvas readback. | 3.2.1, 3.2.2 |
| `decodeFull` | the same without resize, plus the same 1×1 touch (compare `decodePlusTouchMs`), on a sample per type. Shows whether the resize saves any decode work. | — |
| `libheif` | libheif-js wasm in a worker: read, parse, full decode, downscale to 512. Also tries to decode the HEIF thumbnail item. | 3.2.4 |
| `pipeline` | image part of the per-photo analysis without ML. Per photo: exif + hash; tier 1 (dHash + 224² readback); tier 2 (Laplacian variance, mean luma on 512 px). Tier 1 uses the thumbnail if it is ≥ 160 px. Otherwise **one** 512 decode serves both tiers (tier 1 is downscaled from it, `tier1Source: from512`). HEIC: tier 1 from the HEIF thumbnail item decoded by libheif; tier 2 via WebCodecs HEVC tiles when the startup probe passes, else a libheif full decode. | 3.2.x |
| `video` | mediabunny `BlobSource` (streaming): container, codec, rotation, duration, creation time, location atom presence, HDR, `VideoDecoder.isConfigSupported` of the real track config. Poster at 10% of the duration via `VideoSampleSink`, drawn at a 256 px short side. | 3.1.5, 3.2.3 |
| `heicWebCodecs` | HEIC without libheif: the HEIF `hvc1` items go to a WebCodecs `VideoDecoder` (hardware HEVC where available). Thumbnail item, and the primary `grid` (48 tiles of 512² or 45 of 640×896 on iPhone) decoded tile by tile and drawn straight into a 512 px canvas, `irot` applied. Facts: codec string, `isConfigSupported`, ms, upright check. Sample of 30. | 3.2.4 |
| `encode` | 100 slides: cover-crop to 1080×1350, `convertToBlob` JPEG q0.90. HEIC without native support goes through libheif (full decode → crop → encode); `decodePath` shows which path was used. | 2.4 |
| `zip` | client-zip `makeZip` store-only of the 100 JPEGs: stream to null and to a Blob | 2.4 |
| Directory test | `showDirectoryPicker` → new subfolder. Writes the ZIP stream, 100 single JPEGs, and copies N originals via `File.stream().pipeTo()`. | 3.12 |

**Memory.** Two sources are sampled:
- `performance.memory`: the main-thread JS heap only.
- `performance.measureUserAgentSpecificMemory()`: the whole page including workers. It needs `crossOriginIsolated`, resolves lazily (often after ~20 s), so short runs show `n/a`.

Neither source sees decoded image memory or GPU memory. The browser task manager reading (step 6) is the number to record against prd §5.

## Capability matrix

`✓`/`✗` are measured. `?` is to be filled from the page's "Capabilities" table.

| Capability | Edge 158 win (headless) | Chromium 159 win (Playwright, headless) | Chrome desktop | Firefox desktop | Safari macOS | Android Chrome | iOS Safari |
|---|---|---|---|---|---|---|---|
| crossOriginIsolated (dev server) | ✓ | ✓ | ? | ? | ? | ? | ? |
| `<input webkitdirectory>` | ✓ | ✓ | ? | ? | ? | ? | ? |
| showDirectoryPicker | ✓ | ✓ | ? | ? | ? | ? | ? |
| OffscreenCanvas + convertToBlob JPEG | ✓ | ✓ | ? | ? | ? | ? | ? |
| createImageBitmap resize | ✓ | ✓ | ? | ? | ? | ? | ? |
| EXIF orientation applied by default | ✓ (8×4 → 4×8) | ✓ | ? | ? | ? | ? | ? |
| `imageOrientation:'none'` keeps raw pixels | ✗ (still 4×8; per spec, see below) | ✗ | ? | ? | ? | ? | ? |
| `resizeWidth` refers to the oriented output | ✓ (2×4) | ✓ | ? | ? | ? | ? | ? |
| ImageDecoder `image/heic` | ✗ | ✗ | ? | ? | ? | ? | ? |
| HEIC via createImageBitmap (first HEIC file) | n/a (no HEIC) | n/a | ? | ? | ? | ? | ? |
| libheif-js wasm loads in a worker | ✓ 179–217 ms | ✓ 203–214 ms | ? | ? | ? | ? | ? |
| WebGL2 / EXT_color_buffer_float | ✓ / ✓ | ✓ / ✓ | ? | ? | ? | ? | ? |
| VideoDecoder H.264 High 1080p / 4K | ✓ / ✓ | ✓ / ✓ | ? | ? | ? | ? | ? |
| VideoDecoder HEVC Main 1080p / Main10 4K | ✓ / ✓ (HW) | ✗ / ✗ | ? | ? | ? | ? | ? |
| VideoDecoder HEIF `hvc1` items (`hvc1.3.E.L90.B0`, real set) | ✓ (headed, HW) | ✗ | ✓ (Chrome 158 headed, HW) | ? | ? | ? | ? |
| VideoEncoder H.264 1080×1920 / HEVC | ✓ / ✗ | ✓ / ✗ | ? | ? | ? | ? | ? |
| AudioEncoder present | ✓ | ✓ | ? | ? | ? | ? | ? |
| measureUserAgentSpecificMemory | ✓ | ✓ | ? | ? | ? | ? | ? |

## Results

### Synthetic baseline (measured, headless — NOT the real trip set)

- Machine: AMD Ryzen 5 5600H (6C/12T), 16 GB RAM, Radeon iGPU, Windows 11. A mid-range laptop.
- Browsers: Edge 158 headless (`node run-headless.ts msedge 100`) and Playwright Chromium 159 headless-shell.
- Workers: 4. Date: 2026-12-04.
- Input: 100 generated photos:
  - 80 JPEG 4032×3024 (12 MP, ~2.2 MB). Half have EXIF Orientation 6.
  - EXIF + GPS + IFD1 thumbnail: 40% have 160×120, 20% have 320×240, 20% have none.
  - 10 PNG and 10 WebP at 2048×1536.
- Video: one 3 s 1080p H.264 MP4 with rotation 90. HEVC could not be encoded on this machine.
- Synthetic content compresses differently from camera photos. Use these numbers for orders of magnitude, not as targets.

Two runs per browser. The tables show the **second run** (after the review fixes: one decode per photo
in the pipeline, touch-forced decodes, crash-safe pool). First-run numbers are given where they differ.
Run-to-run spread on this laptop is ±15–20%, so compare within a run.

Each cell gives p50 ms per file (p95). Edge is the first value, Chromium is after the `·`.

| Metric | JPEG 12 MP | PNG 3 MP | WebP 3 MP |
|---|---|---|---|
| partial hash (3.1.4) | 1.7 (2.5) · 1.5 (1.9) | 1.4 · 1.3 | 1.6 · 1.4 |
| exifr metadata | 0.8 (2.7) · 0.8 (1.3) | 0.9 · 0.9 | **fails: "Unknown file format"** (exifr 7.1.3 cannot parse WebP) |
| EXIF thumbnail extract + decode | 1.9 (3.3) · 1.7 (2.7) | n/a (no thumbnail) | n/a (exifr) |
| decode → 256 px, 'medium' (+ touch) | 90.4 (106) · 78.0 (86) | 67.7 · 57.2 | 63.3 · 55.7 |
| decode → 256 px, 'low' | 78.4 (122) · 65.7 (79) | 66.7 · 53.8 | 59.4 · 52.4 |
| decode → 512 px | 91.8 (103) · 79.2 (93) | 74.4 · 60.9 | 69.8 · 60.7 |
| decode full size (+ touch) | 68.7 (88) · 65.1 (73) | 68.5 · 53.7 | 62.0 · 49.7 |
| touchMs (1×1 draw + read) after any decode | 0.2–0.4 | 0.2 | 0.2 |
| pipeline proxy (no ML) | 105.2 (120) · 90.3 (102) | 84.8 · 71.2 | 76.8 · 65.1 |
| slide encode 1080×1350 q0.9 (decode + crop + encode) | 191 (230) · 145 (170); JPEG encode alone 28 · 16 ms; ~116 KB per slide | 145 · 102 | 133 · 104 |

| Throughput / export | Edge 158 | Chromium 159 |
|---|---|---|
| pipeline proxy, photos/s (4 workers) | 39.2 (first run, double decode: 27.2) | 45.7 (first run: 24.8) |
| → 1000 photos, image part only (prd §5: whole analysis ≤ 300 s) | **25.5 s (8.5% of budget)** | **21.9 s (7.3%)** |
| est. group files/s, pipeline JPEG / PNG / WebP | 38.2 / 45.7 / 48.3 | 44.4 / 55.8 / 60.6 |
| 100 slides encode (4 workers) | 4.6 s | 3.5 s |
| ZIP store of 100 slides (12.5 MB) → Blob | 95 ms (131 MB/s), overhead 0.11% | 73 ms (171 MB/s) |
| → export of 10×10 total (prd §5: ≤ 60 s) | **4.7 s** | **3.6 s** |
| tier 1 per JPEG: thumbnail path or from-512 (tier1Ms p50) vs a separate decode256 p50 | 2.9 ms vs 90 ms | 2.7 ms vs 78 ms |
| video (H.264) meta / poster at 10% (p50) | 6.4 ms / 107 ms | 5.9 ms / 24 ms |
| → videos: `videoEstSecPer100` = 100 × (meta + poster) / workers | 2.8 s per 100 clips | 0.7 s per 100 clips |
| worker crashes | 0 | 0 |
| main-thread JS heap peak | 6–28 MB | 9.5 MB (coarse, non-precise `performance.memory`) |
| measureUserAgentSpecificMemory | n/a (did not resolve in a ~30 s run) | n/a (`SecurityError` in headless-shell) |

Synthetic findings (to confirm on real files):
- **A resized decode is not cheaper than a full decode in Chromium.**
  - Pixels were forced the same way for every variant (1×1 draw + read). The touch costs only 0.2–0.4 ms after any decode, so `createImageBitmap` decodes eagerly.
  - Even so, a 12 MP JPEG costs 90 ms to 256 px and 92 ms to 512 px, against 69 ms at full size (Edge; Chromium 78/79 vs 65 ms).
  - So the browser decodes at full size and then resizes. There is no DCT-domain downscale.
  - `resizeQuality:'low'` saves about 13–16% on the 256 px decode.
  - Consequence: decode each photo **once** (512 px) and derive 256 px from that bitmap. This raised the pipeline from 25–27 to 39–46 photos/s.
- **The embedded thumbnail is ~30× cheaper for tier 1** (~2–3 ms vs ~80–90 ms). However, tier 2 still needs a 512 decode for every photo.
  So the thumbnail saves tier-1 *latency* (early junk/duplicate decisions before tier 2) more than total time.
- **Orientation.**
  - `createImageBitmap` applies EXIF orientation by default.
  - `imageOrientation:'none'` behaves like `'from-image'`. This is **per spec, not a bug**: the HTML spec replaced `'none'` with `'from-image'` (default) and `'flipY'`, and browsers map the legacy `'none'` to `'from-image'`.
    So raw pixels cannot be obtained this way.
  - `resizeWidth`/`resizeHeight` refer to the oriented output. Header probes (SOF/IHDR/VP8, `ispe`) give the raw dimensions.
  - A thumbnail JPEG has no EXIF of its own, so decoding it never applies the main image's orientation.
  - The synthetic thumbnails are stored un-rotated by construction (like most cameras), so `thumbNeedsRotation` is 100% here. **The real set decides** whether phones pre-rotate thumbnails.
- **exifr cannot read WebP** ("Unknown file format"). The pipeline already treats this as "no metadata" (`exifOk: false`). Sub-task for media-web.
- **Video location atom:** mediabunny's writer + reader round trip with the `com.apple.quicktime.location.ISO6709` raw tag gave `locationSource: none`. Detection is unverified until real iPhone/Android clips are measured. Rotation (90) and creation time were read correctly.
- **HEVC decode** depends on the build/OS: Edge on this machine (hardware) supports it, Playwright Chromium does not.
- **Export is far below the 60 s budget.** It is dominated by full-size decodes, which are needed anyway for 1080×1350 output.
  HEIC slides in Chrome go through libheif. That cost is not measured yet (no HEIC file); the real set will show it in `encode` group `heic`, `decodePath: libheif`.

### Real-set run (2026-12-04)

Product owner's trip, `fixtures/private/trip/`: 568 files, 4.97 GB — 388 HEIC (743 MB, iPhone), 148 MOV HEVC (4.0 GB), 23 JPEG, 5 PNG,
4 DNG (unsupported → ignored). Machine: the same Ryzen 5 5600H laptop, Windows 11, 4 workers; the owner's own Chrome was running during the runs,
so absolute times carry ~±20% noise (libheif p50 moved 750 → 850–1110 ms between runs).
Raw reports: `fixtures/private/results/images-<browser>.{md,json}` + `-memory.txt` (git-ignored, aggregates only).

**Root causes found by the first run and fixed:**

1. **exifr failed on 93% of HEIC ("Unknown file format").** exifr 7.1.3 `HeifFileParser.canHandle` returns false when the `ftyp` box is longer
   than 50 bytes. Current iPhones write a 52-byte `ftyp` (major `heic`, compatible `mif1,MiHB,MiHA,heix,MiHE,MiPr,miaf,heic,tmap`): 361/388 files.
   The 27 that parsed had a 28/40-byte `ftyp`. Not related to file size, chunked reading or the exifr build. Fix (`src/exifUtil.ts`): replace the
   registered `heic` parser with a subclass whose `canHandle` reads the brands of an `ftyp` of any size. Cost: none (exif p50 1.6 ms/HEIC).
   Result: HEIC EXIF 100% parsed, DateTimeOriginal 100%, OffsetTimeOriginal 100%, GPS 98.7%, Make/Model 100% (all three browsers).
   Everything imports exifr through `exifUtil.ts` so the patch is applied before the first parse. Production: same patch in `media-web`, or an upstream fix.
2. **GPS was missing in the pipeline proxy** even where exifr worked: `pick: ['latitude','longitude']` yields nothing, because exifr derives them
   from `GPSLatitude/GPSLongitude/*Ref`, which must be picked too (`EXIF_META_PICK`).
3. **"HEIC thumbnails not found" was the same exifr bug**, not the box parser: `exifr.thumbnail()` threw for the 361 files, so the thumb bench
   failed before its facts were recorded; the 27 files that did run have no thumbnail item. Real numbers: **93% (361/388) of HEICs carry a `thmb`
   item**, `hvc1`, 416×312 (354) or 320×240 (7), with the same `irot` as the primary. libheif's `thumbItemDecodeMs` (~10–13 ms) really decoded
   that item (output long side 416). HEIC has no EXIF IFD1 thumbnail (`exifr.thumbnail` → none). `heifBoxes.ts` now also parses all `iref` types
   (v0/v1), `iloc` (v0–2, construction methods 0/1), `idat`, `hvcC`, grid descriptors and per-item `irot`.
4. **libheif has no downscaled decode** — neither libheif-js nor libheif's C decoding options offer scaling for HEVC. Skipped (prd 3.2.4 note holds).
5. Video location atoms: `com.apple.quicktime.location.ISO6709` is present in 143/148 clips and **parses to a valid lat/lon in 100% of them**
   (`locationParsesToLatLon`). The first run's `locationSource` label showed the accuracy key that happens to come first; now fixed to prefer ISO6709.
6. Memory: the page cannot measure it (`measureUserAgentSpecificMemory` → SecurityError in a Playwright page; main heap only). `run-real.ts`
   now samples the browser's process tree (see "How to run").

**New HEIC paths:**
- **Tier 1 = HEIF thumbnail item via libheif** (`decodeLibheifThumbnail`): reads the file, parses the container, decodes only the thumbnail
  handle → ≤ 256 px bitmap. libheif applies `irot`, output is upright in 100% of 361 files. ~20 ms instead of a ~0.9–1.1 s full decode.
  27 HEICs (7%) without a thumbnail item get tier 1 from the tier-2 image.
- **Tier 2 via WebCodecs HEVC** (`heifWebCodecs.ts`): each grid tile is an independent IDR picture in length-prefixed NAL format, so it is
  decoded exactly like an MP4 `hvc1` key sample with `description = hvcC`. The codec string is built from `hvcC` (`hvc1.3.E.L90.B0` — Main Still
  Picture); a Main fallback string exists but was not needed. Works in **Edge and Chrome on this machine (hardware HEVC)**, not in Playwright
  Chromium. The pipeline picks the path at startup by decoding the first HEIC's thumbnail item with WebCodecs (`pipelineHeicPath`).
  The WebCodecs thumbnail (35–55 ms, fresh decoder per item) is slower than libheif's (~20 ms), so tier 1 stays on libheif everywhere.

| Metric (real set) | Chromium 159 headless | Edge 158 headed | Chrome 158 headed |
|---|---|---|---|
| HEIC EXIF parsed / DateTimeOriginal / Offset / GPS / Make | 100 / 100 / 100 / 98.7 / 100% | same | same |
| HEIF thumbnail item ≥ 160 px · upright after libheif | 93% · 100% | 93% · 100% | 93% · 100% |
| HEIC tier 1 (thumb item via libheif, read+parse+decode) p50 / p95 ms | 17.6 / 25.6 | 22.7 / 40.2 | 23.9 / 44.3 |
| libheif full decode p50 / p95 ms (12.2 MP p50, 24.5 MP p95) | 851 / 2082 | 1027 / 2060 | 1112 / 2616 |
| WebCodecs HEVC grid → 512 px p50 / p95 ms (48 tiles) | not supported | 298 / 524 | 269 / 353 |
| pipeline HEIC path · HEIC tier 2 p50 / p95 ms | libheif · 830 / 1656 | webcodecs · 372 / 528 | webcodecs · 307 / 449 |
| pipeline photos/s → est. 1000 photos (share of 5 min) | 4.36 → 229 s (76%) | 10.0 → 100 s (33%) | 11.75 → 85 s (28%) |
| export 100 slides (HEIC via libheif) · ZIP → Blob | 23.4 s · 149 ms | 32.8 s · 258 ms | 31.2 s · 171 ms |
| video: decoder supported · poster ok · poster p50 ms | 0% · 0% · — | 100% · 96.6% · 511 | 100% · 97.3% · 334 |
| video: creation time · location atom · location → lat/lon · meta p50 ms | 100% · 143/148 · 100% · 5.3 | same · 4.5 | same · 5.1 |
| peak memory, browser process tree: private / working set (MB) | 2015 / 1773 | 2511 / 2682 | 2641 / 2624 |

Before the fixes (first run, Chromium headless): HEIC EXIF 7%, tier 1 = full libheif decode for all HEIC (p50 781 ms), 4.78 photos/s → 209 s per
1000 photos. The pipeline number above is for this set's mix (93% HEIC); "est. 1000" scales it linearly.
The headless Chromium figure is slower than the first run mostly because of machine load (libheif p50 851 vs 752 ms); the tier-1 saving does not show
in the total because tier 2 still needs the full libheif decode for every HEIC (prd 3.2.2: tier 2 covers survivors and all near-dup members, ≈ most photos).

Video posters (HDR HLG HEVC, rotation 90 on 144/148): 3–5 failures per run in Edge/Chrome (`EncodingError: Decoding error`,
`Unsupported configuration`, `Error during flush`) with 4 workers decoding in parallel; the first Edge run had 148/148. Likely hardware-decoder
contention — production should limit concurrent HEVC decoders (e.g. 1–2) and retry once.

Peak private memory per phase (MB) — Chromium / Edge / Chrome: thumb 677 / 634 / 733 · `libheif` 1833 / 1835 / 2003 · pipeline 2015 / 1738 / 1807 ·
encode 1758 / **2511** / **2641** · zip 305 / 917 / 938. The peaks come from libheif full decodes in 4 workers at once (12–24 MP → RGBA 48–96 MB
plus the YCbCr planes inside each worker's wasm heap, which never shrinks) and, in export, from full-size decodes for 1080×1350 slides.
**Over the prd §5 1.5 GB budget** in every browser. Mitigations to evaluate in T-production: at most 1–2 libheif workers, recreate the libheif
module (or the worker) after N decodes to drop the grown wasm heap, WebCodecs grid decode straight to the target size for export too.

### Real trip set — template (fill from the page's Markdown export)

| Metric | Chrome win | Edge win | Firefox win | Safari macOS | Android Chrome | iOS Safari |
|---|---|---|---|---|---|---|
| Files (photo/video), total GB | TBD | TBD | TBD | TBD | TBD (≤ 500) | TBD (≤ 500) |
| exif p50/p95 ms, % with DateTimeOriginal / Offset / GPS | TBD | TBD | TBD | TBD | TBD | TBD |
| % JPEG with EXIF thumbnail · % ≥ 160 px · long side p50 | TBD | TBD | TBD | TBD | TBD | TBD |
| % HEIC with thumbnail item (`heifThumbItem`) · long side p50 | TBD | TBD | TBD | TBD | TBD | TBD |
| thumbnail needs our rotation (% of Orientation 5–8) · aspect mismatch % | TBD | TBD | TBD | TBD | TBD | TBD |
| decode256 / decode512 / full p50 ms (JPEG) | TBD | TBD | TBD | TBD | TBD | TBD |
| HEIC native (createImageBitmap) · decode512 p50 ms | TBD | TBD | TBD | TBD | TBD | TBD |
| libheif: load ms · full decode p50/p95 ms · megapixels | TBD | TBD | TBD | TBD | TBD | TBD |
| libheif thumbnail item decode ms / error | TBD | TBD | TBD | TBD | TBD | TBD |
| pipeline proxy photos/s → est. 1000 photos (s) · est. group files/s JPEG / HEIC | TBD | TBD | TBD | TBD | TBD | TBD |
| video: % decoder-supported (H.264 / HEVC) · poster p50 ms · % with location atom · % creation time · `videoEstSecPer100` | TBD | TBD | TBD | TBD | TBD | TBD |
| encode 100 slides (s) · encode p50 ms JPEG / HEIC (`decodePath`) · ZIP → Blob (ms) | TBD | TBD | TBD | TBD | TBD | TBD |
| directory: supported · ZIP MB/s · 100 JPEGs ms · copy originals MB/s | TBD | TBD | n/a? | n/a? | TBD | n/a? |
| peak memory: task manager (MB) · UA memory (MB) | TBD | TBD | TBD | TBD | TBD | TBD |

## Decisions (planning §3) and the evidence needed

| Question | Evidence from this spike | Synthetic hint | Decision |
|---|---|---|---|
| Embedded thumbnails good enough for tier 1? | `thumb` facts on the real set: % with thumbnail, % ≥ 160 px, aspect-mismatch %, needs-rotation %. `pipeline.tier1Source` split. T3 checks whether embedding/zero-shot quality on 160 px thumbnails is acceptable. | ~30× cheaper than a decode for tier 1. Tier 2 still decodes every photo once, so the gain is mainly early tier-1 results. We must apply the EXIF orientation ourselves if thumbnails are stored raw. | **Yes.** Real set (Chrome): JPEG thumbnail present 69.6% (16/23), all 160 px long side, 0% aspect mismatch; all 15 Orientation-6 thumbnails need rotation applied by us (Orientation 5–8 other than 6 not in the sample; "upright" checks compare aspect only, so 180°/mirror are unverified). HEIC `thmb` item 93% (416×312 / 320×240), ≈20 ms via libheif. |
| HEIC in Chrome | `libheif` full decode p50/p95 and MP; thumbnail-item presence/size and its libheif decode; HEIC share of the set. Use the **est. group files/s of `pipeline` group `heic`** (not bench files/s, which mixes all formats) × HEIC share. Also `encode` group `heic` (libheif path). Safari: `heic.nativeCreateImageBitmap`. | libheif wasm loads in ~180–215 ms per worker. JS API has no downscaled decode (full decode, then resize). | Tier 1 = libheif thumbnail item; tier 2 = WebCodecs HEVC tiles where the probe passes (307–372 ms vs 830 ms libheif), else libheif. Never UA sniffing. |
| Directory export in Safari/Firefox | `showDirectoryPicker` row of the matrix + directory test result per browser | Present in Chromium/Edge. Expected absent in Safari/Firefox (→ ZIP only). | Chromium only (`showDirectoryPicker`); Safari/Firefox → ZIP only, to confirm in T21. |
| Throughput target (prd §5) | `pipeline` photos/s and est. 1000 photos (image part); T3 ML per-photo time; `videoEstSecPer100` × videos/100; encode + ZIP seconds (HEIC share via libheif); task-manager peak memory; mobile run at 500 files. | Image part ≈ 22–26 s per 1000 synthetic 12 MP JPEGs (≈ 7–9% of 5 min) with one decode per photo. Videos ≈ 1–3 s per 100 H.264 clips. Export ≈ 4–5 s of 60 s. | Holds in Chrome/Edge: images 85 s (Chrome) / 100 s (Edge) / 229 s (Chromium, no HEVC) per 1000 photos + ML 80–130 s. Peak memory over budget (2.0–2.6 GB) → mitigations in T8/T15, re-measure in T21. |

## Verdict

Recorded in `.claude/tasks/planning.md` §3 (2026-12-04 real-set runs: Chrome, Edge, Chromium). Image I/O fits the 5-minute budget in Chrome/Edge; memory is over budget and handled in T8/T15/T21; Safari, Firefox and mobile are measured in T21.

## Raw results

(Paste the downloaded Markdown per browser/device here.)
