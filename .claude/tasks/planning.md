# PLANNING — Trip Pack, Phase 0 + MVP-1

Requirements: `.claude/tasks/prd.md`. MVP-2 (reels) draft: `prd-reels-draft.md`. All phases: `docs/roadmap.md`.

## 0. Stack and conventions

- TypeScript (strict, ESM) · pnpm workspaces + Turborepo · React 19 + Vite + Zustand + Tailwind.
- Tests: Vitest (unit; browser mode in Chromium for web packages), Playwright (E2E).
- **Architecture rule:** `packages/core` is pure TS with no DOM/WASM/Workers. It contains every decision: junk rules,
  duplicates, quality, chapters, carousel, framing, plan building, geocoding lookup over injected data.
  This makes it reusable in React Native, in the MVP-2 reels engine and as the reference logic for the Java backend.
- **Development process:** lifecycle via skill `reels-feature`; rules via skills `reels-conventions` and `reels-media-pipeline`;
  implementation by agent `reels-developer` (independent tasks of a wave run in parallel); review by
  `reels-code-reviewer` then `reels-test-reviewer`, sequentially. Human guide: `docs/ai-workflow.md`.

## 1. Libraries (the project is empty, so we reuse external libraries)

| Library | License | Use | PRD |
|---|---|---|---|
| `exifr` | MIT | EXIF date/offset/GPS/make/model/orientation, embedded thumbnails | 3.1.5, 3.2.1 |
| `mediabunny` | MPL-2.0 | Video metadata (creation time, location, rotation, codec), demux for the poster frame | 3.1.5, 3.2.3 |
| WebCodecs `VideoDecoder` | platform | Video poster frame | 3.2.3 |
| `libheif-js` (wasm, lazy) | LGPL-3.0 | HEIC decode where the browser cannot | 3.2.4 |
| `onnxruntime-web` | MIT | Image embedding model + aesthetic head (**WASM only**: WebGPU EP gives wrong embeddings in 1.31.1, see §3) | 3.2.1, 3.3, 3.5 |
| Embedding model (CLIP-class, chosen in T3) | to be verified in T3 (OpenAI CLIP: MIT; SigLIP: Apache-2.0; MobileCLIP: check) | duplicates, zero-shot junk, aesthetics | 3.3–3.5 |
| LAION aesthetic predictor head | MIT | aesthetic score | 3.5 |
| `@mediapipe/tasks-vision` (Face Landmarker) | Apache-2.0 | faces, smile, eyes | 3.2.2, 3.5, 3.8 |
| `client-zip` | MIT | streaming ZIP (store) | 3.12.1 |
| File System Access API | platform (Chromium) | directory save (sorted originals dropped in MVP-1.8, 3.22.7.5) | 3.12, 3.22.7 |
| `idb` | ISC | IndexedDB wrapper for the cache | 3.9 |
| `pixelmatch` | ISC | dev only: golden-image comparison in render-web tests (SwiftShader-pinned) | 3.8 |
| `@axe-core/playwright` (+ `axe-core`) | MPL-2.0 | dev only: accessibility checks in the E2E specs (T66) | 3.22.12 |
| `comlink` | Apache-2.0 | worker RPC | 3.13 |
| `zod` | MIT | TripPlan, overrides, assets validation | 2.3 |
| GeoNames `cities15000` + alternate names (ru) | CC-BY 4.0 | offline reverse geocoding (built by a `tools/` script) | 3.10 |
| Python `open_clip`/`transformers` (tools only) | MIT/Apache | precompute text embeddings of the prompts | 3.3 |

Forbidden: AGPL/GPL (essentia.js, Ultralytics YOLO, aubio…).

## 2. Optimizations vs the literal spec

1. **Two-tier analysis (3.2):** tier 1 uses embedded EXIF/HEIC thumbnails where available. Expected 5–20× cheaper than a full decode;
   T2 must confirm this, including the share of files that actually have a usable thumbnail. Tier 2 decodes at 512 px, and only for photos that survived the junk rules.
2. **Exact duplicates by partial hash** (first and last 64 KB + size): no full-file read.
3. **Text side of CLIP precomputed offline:** the browser ships only the image encoder, and zero-shot becomes a dot product with a JSON matrix.
4. **Near-duplicate search inside a 120 s time window:** O(n·k) instead of O(n²).
5. **IndexedDB feature cache + overrides:** re-opening a trip is fast, and settings changes do not re-analyze (3.9).
6. **Streaming everything:** photos are read one per worker, videos are never read whole, the ZIP is streamed, originals are copied as streams.
7. **One renderer** (WebGL2 in an OffscreenCanvas worker) for preview and export; only the target size differs.
8. **Progressive UI:** chapters and carousels appear as analysis advances; tier-1 results are enough for a first draft.
9. **The P95 sharpness normalization** is recomputed in core from raw values when the item set changes. Raw values are cached.

## 3. Phase 0 decisions (real trip set: 568 files — 388 HEIC, 148 HEVC MOV, 23 JPG, 5 PNG, 4 DNG; Windows laptop, 2026-12-04)

Details and raw numbers: `docs/spikes/images.md`, `docs/spikes/ml.md`; result files in `fixtures/private/results/` (local only).

| Question | Decision | Evidence | Task |
|---|---|---|---|
| Embedded thumbnails for tier 1? | **Yes.** JPEG: EXIF thumbnail (160 px) when present (70%), rotate by EXIF Orientation ourselves (thumbnail is not pre-rotated). HEIC: the HEIF `thmb` item (416×312 / 320×240, 93%) decoded by libheif, ≈20 ms vs ≈0.9 s full decode; libheif applies rotation. Else decode once at 512 px and derive tier 1 from it | T2 real run | T8 |
| HEIC decode path | Tier 1 = libheif thumbnail item everywhere. Tier 2 (512 px) = **WebCodecs HEVC tiles** when a startup probe passes (Chrome/Edge with hardware HEVC: 307–372 ms vs 830 ms libheif), else libheif full decode. Never UA sniffing | T2 real run | T8 |
| exifr on HEIC | exifr 7.1.3 rejects HEIC with `ftyp` > 50 bytes (93% of this iPhone set). Carry the subclass patch (`spikes/images/src/exifUtil.ts`) into media-web and report upstream. GPS: pick raw `GPSLatitude/Longitude/*Ref` tags too | T2 real run | T5 |
| Video metadata / poster | mediabunny: creation time 100%, rotation, ISO 6709 location 143/148 → lat/lon 100%. Posters need HEVC: Edge/Chrome 97% (HDR HLG ok), headless Chromium 0% → poster `null`, video still placed by time/GPS (prd 3.2.3). Limit concurrent HEVC decoders to 2 and retry a failed poster once | T2 real run | T8 |
| Directory export | Chromium only (`showDirectoryPicker` present). Safari/Firefox: ZIP only (to confirm in T21) | T2 capabilities | T15 |
| Throughput (prd §5: 1000 photos ≤ 5 min) | Images only: Chrome 85 s, Edge 100 s, Chromium without HEVC 229 s per 1000 photos. ML embeddings (CLIP B/32, WASM 4 threads): int8 ≈ 80 ms, fp16 ≈ 132 ms per photo → +80…130 s. **Target holds in Chrome/Edge**; browsers without hardware HEVC are at the limit | T2 + T3 real runs | T19 |
| Peak memory (prd §5: ≤ 1.5 GB) | **Over budget: 2.0–2.6 GB**, caused by full-size libheif decodes in 4 workers (wasm heap never shrinks) during tier 2 and export. Mitigation: libheif in ≤ 2 workers, recycle the libheif worker after N decodes, use the WebCodecs path for export too; re-measure in T21 | T2 real run | T8, T15, T21 |
| Export speed (≤ 60 s for 10×10) | 23–33 s with HEIC via libheif | T2 real run | T15 |
| OS sidecar files | Skip `._*`, `.DS_Store`, `Thumbs.db`, `desktop.ini` at picking (prd 3.1.2) | real set | T5 |
| Embedding backend | **WASM only** (4 threads). ORT Web 1.31.1 WebGPU EP: int8 output wrong on every GPU (cos to reference 0.23–0.49), fp16 drifts (0.73–0.97). Re-test `spikes/ml/scripts/bench.ts --verify-eps webgpu` on every ORT upgrade. Speed WASM: int8 48 ms, fp16 122 ms per photo. Ship an embedding validity self-check (degenerate → degraded mode, prd 3.13). Cache key includes model, variant, EP | T3 fix run | T13 |
| Embedding model | **OpenAI CLIP ViT-B/32, int8 (`quantized`), WASM.** Beats fp16 on owner labels (pair AP 0.66 vs 0.59, PRD-setting F1 0.71 vs 0.62) and is faster (real originals, 4 threads: 11 vs 7.3 img/s). Burst cos 0.946, AUC 0.93. Aesthetic head (LAION V1) spreads 1.5–7.7 — works. MobileCLIP rejected (licence). Licence: MIT; the model card's "deployed use out of scope" is non-binding — owner decision 2026-12-06: ship in MVP, review before public launch / fundraising (`docs/roadmap.md`, SigLIP Apache-2.0 is the fallback) | T3 calibration 2026-12-06 | T13 |
| Duplicate thresholds (3.4) | **60 s, cos ≥ 0.93, dHash ≤ 16** (P 0.80, R 0.73; prd 3.4) | T3 calibration | T17 |
| Junk rules (3.3) | Zero-shot `screenshot` and `accidental` **removed** (precision 0.29 and 0.00); screenshot = PNG without Make only. `document` zero-shot → **suspect** (kept, out of carousels, user confirms; prd 3.3.6, 3.11.6). `dark` unchanged (too few positives); `blurry` recalibrated in T26 (prd 3.15.2: tileMax < 500 and subjectSharpNorm < 0.05) | T3 calibration, T26 | T16, T18, T20, T26 |
| Tier-1 size (prd 3.2.1 "≤ 256 px") | **Keep ≤ 256 px long side** (thresholds were calibrated on it). Synthetic check: "short side 224" is closer to the full-resolution embedding on UI/document images (cos 0.95/0.99 vs 0.85/0.96); revisit only if zero-shot quality matters again | T3 | T8, T13 |
| Face Landmarker vs Face Detector | Same speed on real originals (≈10.5 ms/img). **Landmarker missed all 3 faces the Detector found** on 100 real photos (small faces). → **Detector for count/boxes**, Landmarker on face crops for smile/eyesOpen. T14 (2026-12-06): detector = **BlazeFace full-range** (192 px input; short-range found 0 of 6 faces in 512 px group shots, full-range 6 of 6), ≈11 ms/img; Landmarker on 1.8× face crops at 256 px ≈18 ms/face, max 5 faces per photo; face pool = T12 WorkerPool (CPU delegate, ≈5 MB models) | T3 bench 2026-12-06, T14 fixtures | T14 |
| Not measured yet | Safari, Firefox, Android/iOS | — | T21 |

## 4. New components

```
reels-maker/
├─ package.json, pnpm-workspace.yaml, turbo.json, tsconfig.base.json, eslint.config.js, .prettierrc
├─ .github/workflows/ci.yml
├─ docs/  roadmap.md · ai-workflow.md · spikes/{images,ml}.md · perf.md · deploy.md
├─ spikes/
│  ├─ images/   decode/thumbnail/HEIC/EXIF/JPEG-encode/ZIP/FS-access + video metadata & poster benchmark page
│  └─ ml/       embedding models, zero-shot, aesthetics, faces, duplicate calibration page
├─ tools/
│  ├─ geo/build_geo.py            GeoNames → compact grid file (+ ru names, attribution)
│  ├─ ml/build_prompts.py         prompt text embeddings → prompts.json; model export/quantization notes
│  └─ make-luts/make_luts.py      look LUTs (.cube)
├─ fixtures/media/                small licensed/self-made test photos & videos (real trip set stays local, git-ignored)
├─ packages/
│  ├─ core/src/
│  │  ├─ types/      media.ts · features.ts · plan.ts (zod TripPlan, overrides) · errors.ts · request.ts
│  │  ├─ rng.ts
│  │  ├─ quality/    normalize.ts (P95) · quality.ts (3.5)
│  │  ├─ junk/       junkRules.ts (3.3)
│  │  ├─ dedupe/     exactDup.ts (3.1.4 decision part) · nearDup.ts (3.4, union-find)
│  │  ├─ chapters/   segment.ts (3.6.2–3) · naming.ts (3.6.4) · geo.ts (reverse lookup over injected grid, 3.10)
│  │  ├─ carousel/   select.ts (3.7) · framing.ts (3.8.1–5) · color.ts (3.8.6)
│  │  ├─ looks/      looks.ts (look id → LUT id + intensity)
│  │  ├─ plan/       buildPlan.ts (orchestrates core) · applyOverrides.ts
│  │  └─ index.ts
│  ├─ media-web/src/  capabilities.ts · pick.ts (folder/dnd/multi) · ingest.ts (limits, metadata, capturedAt) ·
│  │                  partialHash.ts · imageDecode.ts (thumbnail/downscale/HEIC) · videoPoster.ts
│  ├─ analysis-web/src/ pool.ts · metrics.ts · metrics.worker.ts · embed.worker.ts (ONNX: embedding, aesthetic, zero-shot) ·
│  │                    faces.worker.ts · models.ts (lazy load + Cache API) · analyzeTrip.ts (tier 1/2 scheduling) · cache.ts (IndexedDB)
│  ├─ render-web/src/   gl/{renderer.ts, shaders/{color,lut,blur,compose}.glsl, cubeParser.ts} · renderSlide.ts · renderer.worker.ts
│  ├─ export-web/src/   zip.ts · directory.ts · exportCarousels.ts · exportOriginals.ts · naming.ts (paths, collisions)
│  └─ assets/           luts/*.cube · ml/{prompts.json, models.md} · geo/cities.bin + ATTRIBUTION.md · LICENSES.md
└─ apps/web/src/
   ├─ app/       App.tsx · store.ts · i18n/ru.ts
   ├─ pipeline/  runTrip.ts (ingest → analysis → plan, progress, cancel, resume) · rebuild.ts
   ├─ screens/   Unsupported · Pick · Processing · Review · Excluded · Export · About (attributions)
   └─ components/ ChapterCard · CarouselEditor · SlideThumb · AlternatesDrawer · DateRangeSection · ProgressStages · ErrorBanner
```
Video rendering (`render-web` video compositor, exporter, preview) and `audio-web` are added in MVP-2.

## 5. Task dependency graph

```
Wave 1   T1 Scaffold
           ├───────────────────┬───────────────────┐
Wave 2   T2 Spike images/IO    T3 Spike ML          T4 core: types/plan/errors/RNG
         ── GATE: Phase 0 results → decisions §3 → product owner confirms ──
Wave 3   T5 Ingest ◄ T2,T4     T6 Geo dataset+lookup ◄ T4     T7 Looks+LUTs ◄ T4
Wave 4   T8 Image decode ◄ T2,T5   T9 Cache ◄ T4,T5   T10 Chapters ◄ T4,T6   T11 Slide renderer ◄ T2,T4,T7
Wave 5   T12 Metrics ◄ T8   T13 Embeddings ◄ T3,T8   T14 Faces ◄ T3,T8   T15 Export ◄ T5,T11
Wave 6   T16 Quality + junk ◄ T4,T12,T13,T14
Wave 7   T17 Near-duplicates ◄ T16
Wave 8   T18 Carousel + plan + overrides ◄ T7,T10,T16,T17
Wave 9   T19 Pipeline orchestration ◄ T5,T8,T9,T10,T12–T14,T16–T18
Wave 10  T20 UI ◄ T15,T19
Wave 11  T21 QA/E2E/perf ◄ T20      T22 CI + deploy ◄ T20
```

| Wave | Tasks |
|---|---|
| 1 | T1 |
| 2 | T2, T3, T4 → **gate** |
| 3 | T5, T6, T7 |
| 4 | T8, T9, T10, T11 |
| 5 | T12, T13, T14, T15 |
| 6 | T16 |
| 7 | T17 |
| 8 | T18 |
| 9 | T19 |
| 10 | T20 |
| 11 | T21, T22 |

**Gate after wave 2:** show the spike results (speed, quality of duplicate/junk detection on the real trip set, browser support).
Record the §3 decisions, update thresholds in prd §3.3–3.4 if calibration changed them, and wait for confirmation.

## MVP-1.1 — Selection-quality eval (prd 3.14)

Why: real-trip test (2026-12-06) showed the ranking is wrong (food/signs/hotel rooms, no people). Diagnosis in code: zero-shot knows only
junk labels (food and hotel room are *inside* the `travel` prompts); LAION V1 aesthetic, Laplacian sharpness and colorfulness favour food
close-ups and signs; the face term `(0.5 + 0.5·smile)·eyesOpen` lowers photos with people versus photos without faces (term skipped);
MMR diversity is visual only (no content-type quotas). First measure, then fix (next feature: content categories + ranking rework).

- Reuse: `buildPlan` scoring (`classifyPhotos`, `qualityScore`, `coverScore`, `sharpnessP95`) — export the per-photo scoring as one function
  used by both `buildPlan` and `explainPlan`, so the debug numbers are the real ones.
- Golden set: offline `tools/ml/heic_thumbs.mjs` (libheif-js, LGPL, dev-only) + `tools/ml/match_posted.py` (CLIP fp16 + NCC) →
  `fixtures/private/eval/kemer/posted_matches.json` (25 photos, 4 posts). Data never committed.
- New files: `packages/core/src/debug/explain.ts` (+ test), `apps/web/src/debug/debugMode.ts`, button in the review screen,
  `apps/web/e2e/eval.spec.ts`, `docs/eval.md` (how to run, baseline numbers).

| Wave | Tasks |
|---|---|
| 12 | T23 core explain |
| 13 | T24 debug mode + eval spec → **gate: baseline numbers shown to the owner** |

## MVP-1.2 — Selection rework (prd 3.15)

Order = the owner's plan: blur → subjects/quotas → aesthetic → people, eval (3.14.3) after each step. T25 is the shared analysis change
(one `ANALYSIS_VERSION` bump for all new features) so steps 2–5 are core-only and re-run on the cached analysis.

- Subject prompts (probe on trip A, CLIP B/32, logit 100, mean-of-prompts centroids): people = person / portrait / selfie / woman posing /
  man posing / group of friends / people on vacation / person on the beach / child; landscape = landscape / sea / mountains / sunset / beach /
  canyon / nature / sky; city = city street / building / architecture / town at night / monument; food = food on a plate / meal / drink /
  dessert / restaurant table with food; interior = hotel room / bedroom / bathroom / room interior / hotel lobby; utility = restaurant menu /
  price list / information board with text / timetable / product label / map on a board / close-up of a sign with text; nightlife = neon
  lights at night / illuminated sign at night / party venue at night / decorations with lights; animal = animal / cat / dog
  (all as "a photo of …"). Probe result: trip 832 → people 193, landscape 262, food 116, utility 76, nightlife 53; golden 25 → no
  `utility`, 1 `food` (a person at a table — the face detector rescues it). Summary baseline: 7/10 `food` at p ≥ 0.93.
- Raw LAION on trip A: P5 4.31, P50 6.00, P95 7.27 → the old `(s−3)/4` clamp saturates at the top ~10 %, exactly the food close-ups.
- Blur thresholds (`BLUR_TILE_MAX_ABS`, `BLUR_TILE_MAX_REL`) are calibrated in T26 from the `.rows.json` dump of the T25 eval run.
- Files: `packages/core/src/types/features.ts`, `packages/analysis-web/src/{metrics.ts,embedding/*}`, `tools/ml/{prompts_src.json,build_prompts.py}`,
  `packages/assets/ml/prompts.json`, `packages/core/src/{junk/junkRules.ts,quality/*,carousel/*,plan/buildPlan.ts,debug/explain.ts}`,
  new `packages/core/src/quality/subject.ts`, `apps/web/e2e/eval.spec.ts`, `docs/eval.md`.

| Wave | Tasks |
|---|---|
| 14 | T25 analysis v2 → eval run (cold), dump rows |
| 15 | T26 blur → eval |
| 16 | T27 subjects + quotas → eval |
| 17 | T28 aesthetic per trip → eval |
| 18 | T29 people bonus → eval → **gate: owner looks at the summary** |

### T26 blur calibration (trip A, T25 eval dump, 819 photos with tier 2)
- `sharpnessTileMax`: P5 1522, P10 2492, P20 4312, P50 9987, P95 36598. Golden (25): min 2250 (night portrait), all others ≥ 2268; rel to P50 0.23–3.2.
- Old rule excluded 204 photos as `blurry`; visual check of contact sheets by tileMax band: < 1000 → mostly hazy mountains, dusk sea, moving
  cats (some really soft); 1000–4000 → sharp portraits, sunsets, food, plane-window shots: **not blurry**. Laplacian variance on denoised
  phone HEIC is low for smooth/hazy content, so the rule must only catch "no sharp region at all".
- Decision: `BLUR_TILE_MAX_ABS = 500`, `BLUR_TILE_MAX_REL = 0.05` (both must hold) → ≈ 8 photos excluded, 4.5× below the softest golden photo.

### Offline ranking probe (t26 rows dump, 530 kept, golden rank incl. near-dup partner)
| Variant | median rank | golden in top 20 / 50 / 100 | top-20 kinds |
|---|---|---|---|
| T27 kindFactor only (legacy aesthetic) | 82 | 4 / 9 / 14 | landscape 11, people 9 (food 0) |
| + T28 percentile aesthetic, weights .20/.35 | 75 | 2 / 10 / 14 | landscape 13, people 7 |
| + T29 new faceTerm, people factor 1.0 | 85 | 2 / 11 / 14 | people 9, landscape 11 |
| + people factor 1.15 | 108 | 3 / 7 / 12 | people 20 → **dropped** |
Before T27 (t26 eval) the top of the ranking was food; kindFactor alone removes food from the top 20.

## MVP-1.3 — Selection polish (prd 3.16)

Owner feedback after MVP-1.2 (2026-12-07): order, strangers, near-identical slides, aesthetics, summary = best, length 3–10.
Every step is measured with eval v2 (scene recall) on trip A; analysis changes are batched into one `ANALYSIS_VERSION = 3` bump (T32)
so the following core steps re-run on the cache.

- **Face identity model:** SFace (OpenCV Zoo `face_recognition_sface_2021dec`, Apache-2.0, ~37 MB fp32 → int8 ~10 MB via
  `onnxruntime.quantization`), ONNX Runtime Web in the existing faces worker after MediaPipe (keypoints → similarity transform → 112×112 crop
  on OffscreenCanvas). Alternatives rejected: InsightFace/ArcFace weights (non-commercial), face-api.js recognition (unmaintained, TF.js
  runtime on top of ORT). Training-data provenance (MS-Celeb-derived sets) is recorded in the licence review for public launch, like CLIP.
  T32 gate: if the licence file or the measured accuracy (cluster purity on a trip A contact sheet < 90 %) fails, stop and ask the owner.
  T32 result: licence Apache-2.0 (gate passed); fp32 shipped (38.7 MB, 2 parts; int8 variants 0.954–0.979 cosine to fp32 < 0.98).
  The accuracy part of the gate runs in T33 (needs core clustering; identity vectors never leave the cache): rows dump gets per-face
  cluster ids + boxes, contact sheet of face crops per cluster from the eval thumbs.
- **Privacy:** identity vectors are biometric data — kept only in the IndexedDB analysis cache (cleared with it), never exported, never in
  debug dumps (`.rows.json` gets cluster ids only).
- **Aesthetic probe (T34):** offline on the v3 rows dump (Python in the scratchpad, no user data in the repo): LAION rank vs prompt rank vs
  mean, ± awkward-face penalty; metric = golden scene-aware median rank and golden count in the top 50.
- **Aesthetic probe result (T34, trip A, t33b rows, 530 kept, 25 golden, scene-aware rank = best of golden / ambiguous
  runner-up / near-dup partner / scene sibling):**

  | Aesthetic input | Cover weights a/q | median rank | golden top 20 / 50 / 100 | top-20 kinds |
  |---|---|---|---|---|
  | LAION rank (T28) | .35/.65 | 135 | 4 / 9 / 12 | people 9, landscape 11 |
  | prompt rank | .35/.65 | 99 | 2 / 9 / 13 | landscape 14, animal 5, nightlife 1 — no people |
  | mean of both ranks | .35/.65 | 102 | 5 / 9 / 12 | landscape 16, people 3, animal 1 |
  | mean of both ranks | .50/.50 | 96 | 5 / 9 / 14 | landscape 15, people 3, animal 1, nightlife 1 |

  Awkward-face penalty: identical numbers in every variant. On trip A `jawOpen` p95 = 0.026 over 104 face photos, `eyesOpen < 0.5`
  in 1; the rule hits exactly 1 photo and it is golden → **not shipped** (revisit with a trip that has real mid-word shots).
  Eval with the mean (t34): summary scene recall 1 → 0/25, summary lost 2 people shots and the palm sunset (prompt 0.09), gained a
  shop interior and 2 cats; with prompt weight 0.25 (t34b) the palm sunset was still replaced by another sunset. **Owner decision:
  prompt aesthetic not scored** (LAION rank only); summary gets an `animal` cap of 1 and people minimum `min(4, ceil(N/3))`.
  Cover weights stay .35/.65: the .50/.50 gain (102 → 96) is within the noise of 25 golden photos. Prompt rank alone is rejected:
  it drops people from the top 20 (MVP-1 failure mode).
- **Floors (T35)** and **slide similarity (T31)** calibrated on trip A dumps; numbers recorded here.
- **Floor calibration (T35, trip A, t34c rows, 507 carousel candidates, 25 golden):** a golden photo is "above" when the best
  strength in its scene (itself, ambiguous runner-up, near-dup partners, scene siblings of 3.16.1) ≥ the floor.

  | Percentile | Floor | Golden scenes above | Chapters with ≥ 3 eligible (of 10) |
  |---|---|---|---|
  | P50 | 0.523 | 20/25 (80 %) | 8 |
  | P60 | 0.570 | 18/25 | 8 |
  | P70 | 0.628 | 14/25 (56 %) | 8 |
  | P80 | 0.688 | 12/25 | 6 |
  | P90 | 0.793 | 9/25 | 4 |

  **`F_chapter` = P50** (the only value meeting ≥ 80 %); the two smallest chapters (7 and 9 candidates, 2 eligible each) lose their
  carousel and keep alternates. **`F_summary` = P90** kept: ~50 photos above it, so the summary stays at 10 slides on trip A.
- **Slide similarity calibration (T31, trip A, t29v2 dump):** slide-vs-candidate pairs with Δt > 1 min, contact sheets of 8 random
  pairs per band. `SLIDE_MAX_SIMILARITY = 0.88` kept.

  | Cosine band | Pairs | Verdict |
  |---|---|---|
  | 0.82–0.85 | 75 | different shots (other subject/framing); keep both |
  | 0.85–0.88 | 28 | same place, different shot (pier vs umbrella, sunset vs boat); keep both |
  | 0.88–0.91 | 14 | near-identical: same pose 1–5 min apart, same selfie, same dish, same lagoon view; skip |
  | 0.91–0.94 | 2 | near-identical; skip |

  Eval: similar slide pairs 7 (5 of 11 carousels) → 0; scene recall unchanged (summary 1/25, carousels 5/25).
- Files: `apps/web/e2e/eval.spec.ts`, `packages/core/src/debug/explain.ts`; `packages/core/src/carousel/{select,summary,order}.ts` (new
  `order.ts`); `packages/core/src/quality/{subject,aesthetic,quality,identity}.ts` (new `identity.ts`); `packages/core/src/types/features.ts`;
  `packages/analysis-web/src/faces/*`, `packages/analysis-web/src/embedding/*`; `tools/ml/{prompts_src.json,build_prompts.py,
  build_face_model.py}`; `packages/assets/ml/{prompts.json,models.json}`; `tools/ml/install_app_models.py`; `apps/web` carousel-size label;
  `docs/eval.md`.

| Wave | Tasks |
|---|---|
| 19 | T30 eval v2 ∥ T31 no near-identical slides → eval |
| 20 | T32 analysis v3 (face identities, jawOpen, prompt aesthetic) → cold eval, rows dump → **gate if licence/accuracy fails** |
| 21 | T33 strangers → eval, then T34 aesthetic v2 (probe → formula) → eval (both core, sequential) |
| 22 | T35 variable length + floor → eval |
| 23 | T36 order → eval → **gate: owner reviews the summary and two chapter carousels** |

## MVP-1.4 — Export quality (prd 3.17)

Owner decision 2026-12-08: full-quality slides and originals in the ZIP for every browser.

- **Slide size:** `EXPORT_SIZE` becomes a per-slide output size (`exportSizeFor(slide, source)` in render-web/export-web,
  1080…2160 wide, 4:5); `JPEG_QUALITY` 0.95. `decodeSizePx` already scales the decode to the output size; `MAX_OUTPUT_SIDE_PX`
  4096 covers 2700. Blur σ already scales with width. Worker memory: a 2160×2700 RGBA canvas ≈ 23 MB + decoded bitmap
  ≤ ~35 MB per in-flight task; keep `EXPORT_RENDER_CONCURRENCY` unless the perf run shows tab memory > 1.5 GB.
- **ZIP parts:** client-zip (MIT, already used) per part; a `planZipParts`-style pure splitter over entry sizes (originals:
  `File.size`; slides: real size, only in part 1) + an on-demand part builder that resumes from the next entry index.
  Rejected: one streamed ZIP via `showSaveFilePicker` (Chrome/Edge only — those already have «В папку»); Service Worker streamed
  download (extra moving part, Safari support uneven).
- Files: `packages/render-web/src/constants.ts`, `renderSlide.ts`; `packages/export-web/src/{exportCarousels,sources,zip,
  exportTrip,constants}.ts` (+ new `zipParts.ts`); `apps/web/src/export/exportJob.ts`, `components/ExportDialog.tsx`,
  `app/i18n/ru.ts`; golden/size tests; `docs/perf.md` re-measured.

| Wave | Tasks |
|---|---|
| 24 | T38 full-quality slides (render-web + export-web carousels) |
| 25 | T39 originals in the ZIP, parts (export-web zip/exportTrip + web export dialog) → perf re-run |

## MVP-1.5 — Dense chapters (prd 3.18)

Owner complaint 2026-12-08 (trip B, Osaka): one carousel for a 6-day trip. Diagnosis in prd 3.18 (eval dump
`fixtures/private/eval/osaka/`, git-ignored). Pure `packages/core` work; no analysis change (`ANALYSIS_VERSION` unchanged),
no plan schema change (`version` stays 1: episodes are ordinary chapters).

- **Episodes (T41):** in `chapters/segment.ts`, after `mergeSmallChapters`: `splitDenseChapters` = boundary scan with the
  3.18.1 rule (last-geotagged tracking for the distance, reuse `haversineKm`) + a merge reusing the `mergeSmallChapters` shape
  with `EPISODE_MIN_PHOTOS` and no same-day condition (episodes of one chapter). `ChapterSegment` gains
  `episode: { readonly group: number; readonly index: number; readonly count: number } | null` (`group` = index of the parent
  chapter, `index`/`count` among its episodes) so `nameChapters` can add the part suffix and resolve collisions inside a group.
  Part from local wall time (`toLocalWallMs`, already on every entry). Constants in `constants.ts` with prd refs.
  Rejected: splitting by embedding scene change (no gain on trip B, adds ML dependency to chapters); fixed-size chunks.
- **Per-chapter floor (T42):** `buildPlan.ts` `fillChapter` takes `min(F_trip, strengthFloor(chapter strengths, 0.5))`;
  `tripFloors` unchanged. `explain.ts` needs no change (it reads the plan).
- **Eval (T43):** `eval.spec.ts` unchanged; trip B uses an empty golden file (`posts: []`) — only the plan and carousel counts
  matter. Record trip A and trip B rows in `docs/eval.md` (numbers only). Owner gate on trip B.
- Order of the two core tasks does not matter (disjoint files: segment/naming vs buildPlan), but T42 changes outcomes the
  T41 split depends on for acceptance, so T43 runs after both.

| Wave | Tasks |
|---|---|
| 26 | T41 episodes in dense chapters ∥ T42 per-chapter floor |
| 27 | T44 adaptive split (added after the first T43 run: continuous-shooting days on trips A and C stayed whole) |
| 28 | T43 eval on trips A, B, C → owner gate |

T44: a pure recursive splitter in `segment.ts` applied to each episode after `mergeSmall` (and to a chapter left as one episode),
before the "one episode → unsplit" check; gaps over all items (videos too), photo counts over photos only.

## MVP-1.6 — Adding photos to a carousel (prd 3.19)

Owner request 2026-12-08: add slides, from the alternates or any other photo of the trip; max 20 slides (`CAROUSEL_SIZE_MAX`,
already 20 in `packages/core/src/constants.ts`). No new libraries. Plan/overrides `version` stays 1 (`added` is optional).

- **Core (T45):** `carouselOverrideSchema.added` + superRefine (unique; disjoint from `removed` and from `replaced` values);
  `applyAdded` in `applyOverrides.ts` between `applyRemoved` and `applyOrder`; a second predicate in `EditContext`
  (`addable`: kept photo of the trip, not an uncleared suspect) — `allowed` (own chapter) stays for `replaced`.
- **Web (T46):** `review/edits.ts` — `addSlide` (+ `added`-aware `removeSlide`/`replaceSlide`/`takeOut`); new pure
  `review/addCandidates.ts` (tabs data: alternates, all photos grouped by chapter, restorable excluded with reasons, suspect
  flags; excludes current slides) — unit-tested; new `components/AddPhotosDrawer.tsx` (tabs, paging 60, lazy thumbs via the
  existing `SlideThumb`/`ExcludedThumb` pattern, counter, «Добавить»); `CarouselEditor.tsx` «Добавить фото» button;
  `screens/Review.tsx` — drawer state + viewer source kind `"add"` with the «Добавить» action; `app/i18n/ru.ts`;
  e2e in `apps/web/e2e/edits.spec.ts` (add from alternates, add from another chapter, add an excluded photo → it leaves the bin,
  remove an added slide → back to the candidates; the export ZIP has N+1 slides).
- Rejected: a separate «add» mode inside `AlternatesDrawer` (two different lists and actions make it hard to read); adding
  photos to chapters without a carousel (not requested; needs a generated carousel shell — roadmap Phase 4).

| Wave | Tasks |
|---|---|
| 29 | T45 core: `added` override |
| 30 | T46 web: «Добавить фото» picker |

## MVP-1.7 — Auto-enhance, one style per carousel; date range under «Дополнительно» (prd 3.20–3.21)

Owner decisions 2026-12-08: enhance on by default; on/off per trip / carousel / photo + trip strength slider; slides only
(originals unchanged); manual sliders and date auto-suggest deferred. No new libraries.

- **Tone features (T47):** `metrics.tier2` (analysis-web, worker) computes `tone` from the 512 px bitmap it already has:
  64-bin luma histogram + mid-luma RGB mean (one pass over `ImageData`). `ItemFeatures.tone` optional in the zod schema and
  in `cache.ts` (compact like `hist`); `analyzeTrip` work planning treats a cached photo without `tone` as "tier 2 missing"
  (reuses the existing tier-2-only path) — no `ANALYSIS_VERSION` bump, so embeddings/faces are not recomputed. Cost on the
  first reopen of an old trip: one 512 decode per photo (≈ tier-2 time only).
- **Core (T48):** new `packages/core/src/carousel/enhance.ts` (pure): `estimateEnhance(tone, colorfulness)`, `harmonize(slides)`,
  `withStrength(color, s)`, percentile/`L(x)` helpers; replaces `color.ts` `slideColor` (kept only as identity export if still
  referenced). `SlideColor` v2 in `types/plan.ts`; `buildSlide` / `buildPlan` produce enhanced colors with harmonization per
  carousel (chapters + summary); `planOverridesSchema.enhance` + application in `applyOverrides.ts` after carousel edits
  (re-harmonize the edited slide set, then strength/on-off). Constants with prd refs in `constants.ts`.
- **Render (T49):** `color.glsl` rewritten per prd 3.20.6 (linear WB, levels, gamma, local tone, contrast, vibrance with skin
  guard); new low-res luma base pass in `renderer.ts` (downsample to 1/16 + existing separable blur program) bound as
  `u_base`; uniforms from `SlideColor` v2; a full-frame "adjusted image" render entry for the slide viewer
  (`renderAdjusted(bitmap, color, size)` through the worker protocol). Golden tests: identity == plain path; each op on a
  synthetic gradient; perf check of the extra pass.
- **Web (T50):** `review/edits.ts` builders `setEnhanceTrip/Strength/Carousel/Item` (with clearing rules 3.20.5); Review
  toolbar switch + slider; `ChapterCard`/`CarouselEditor` switch + hold «До/после» (renders with identity, not persisted);
  slide actions + viewer source "slides" use `renderAdjusted`; i18n.
- **Date range (T51):** `DateRangeSection.tsx` (was `TripSettingsForm.tsx`, T62) — `<details>` «Дополнительно» (open when a range is set) + hint. Independent.
- **Eval (T52):** debug-mode before/after contact sheets (identity vs on) per carousel + metrics of prd 3.20.8 in
  `eval.spec.ts` dump; `docs/eval.md` rows; perf re-run in `docs/perf.md`; owner gate, constants tuned.
- Rejected: ML enhancement (Zero-DCE/HDRNet class) for now — heavier, less predictable, needs a model licence check; can
  replace step 3 later behind the same `SlideColor` contract. Per-pixel histogram matching between slides (too strong,
  kills variety). Bumping `ANALYSIS_VERSION` (forces full re-analysis).

| Wave | Tasks |
|---|---|
| 31 | T47 tone features ∥ T51 date range under «Дополнительно» |
| 32 | T48 core: enhance + harmonize + overrides |
| 33 | T49 render: enhance shader ∥ T50 web: enhance UI (disjoint packages; T50 uses `renderAdjusted` from T49 → T50 starts after T49's protocol is in, or runs second in the wave) |
| 34 | T52 eval: before/after on trips A, B, C → **owner gate** (constants tuning) |

## MVP-1.8 — Redesign: calm review, slide formats, save, captions (prd 3.22)

Owner decisions 2026-12-08/09 (design canvas `a200e807-…`, variant A). No new runtime libraries; one new asset: **Inter**
(SIL OFL 1.1, woff2 self-hosted in `apps/web/public/fonts/`, licence in `packages/assets/licenses/` + About). Web Share
API and `showDirectoryPicker` are feature-detected, never UA-sniffed.

- **Format (T53 core, T57 render/export):** `SlideFormat` + `formatAspect()` in `core/types/request.ts`; `framing.ts` takes
  the aspect as a parameter (`SLIDE_ASPECT` → default for 4:5); `"original"` = full frame, modes ignored in
  `applyOverrides`. `TripPlan.format` echo. render-web `exportSizeFor(slide, srcW, srcH, aspect)` generalised + 4096 long-side
  cap; preview size derived from the aspect in `mediaService.ts`. Golden tests for 1:1 and original.
- **Groups + publication order (T54 core):** new `core/src/plan/reviewGroups.ts` (pure): groups by local day, labels/titles
  per prd 3.22.6.3, short titles (6.7), effective order + numbers (6.6). `Chapter.part` set by `episodes.ts`.
  `planOverridesSchema.carouselOrder`. Export and UI both consume `publicationOrder()` — one source of numbers.
- **Captions (T55 assets/tools, T58 core):** `tools/ml/prompts_src.json` + `build_prompts.py` → `sceneLabels` matrix in
  `prompts.json` (embedding via the existing CLIP text encoder; same pipeline as subjects); phrase bank
  `packages/assets/captions/ru.json` + zod schema + a bank lint test (style rules 3.22.8.2) in assets. Core
  `core/src/captions/{scene,slots,generate,styleRules}.ts`: pure, deterministic (hash of key+seed, no RNG state),
  injected bank + scene matrix. `CarouselOverride.caption`.
- **Design foundation (T56 web):** `index.css` CSS variables for both themes (`:root`, `@media (prefers-color-scheme: dark)`,
  `[data-theme]`), Tailwind theme mapping (`bg-surface`, `text-soft`…), `app/theme.ts` (read/store/apply), primitives in
  `components/ui/` (`Button`, `Segmented`, `Dialog`, `Popover`, `IconButton`, `Stepper`, `Toast`), `AppHeader`. Contrast
  check of token pairs as a unit test (WCAG formula).
- **Export (T60 export-web):** delete `exportOriginals.ts` and originals paths in `exportTrip.ts`/`zipParts.ts`/`directory.ts`;
  new layout `<Trip>/<NN title>/NN.jpg` driven by a `jobs` list built from `publicationOrder()`; `exportCarousel(job)`
  returns `File[]` for share; parts at carousel boundaries only.
- **Web screens:** T61 Review (layout, sidebar groups, format segmented, carousel rows, drag within group via pointer events +
  keyboard — no DnD library; mobile layout), T62 Pick + settings popover (`review/TripSettingsPopover.tsx` draft + `components/DateRangeSection.tsx`; `TripSettingsForm`/`LookPicker` removed),
  T63 caption row, T64 save (dialog replaces `screens/Export.tsx`, per-carousel save + share two-step, trip name default
  `review/tripName.ts`), T65 Processing + Excluded restyle (ETA in `app/progress.ts`), T66 cleanup + E2E + axe
  (`@axe-core/playwright`, MPL-2.0 — dev only) + docs.
- **i18n file is shared** by all web tasks → web tasks run sequentially (one agent at a time edits `ru.ts`, `store.ts`).
- Owner gate T59 (2026-12-10): generated human-like captions wanted → spike T68 compares an on-device WebGPU LLM (permissive runtime + model licence) and a cloud LLM (Claude API, facts only, opt-in in product); the phrase bank stays as the offline fallback.
- Rejected:
  a DnD library (small need, a11y handled by keyboard moves); Google Fonts CDN (privacy, COEP); persisting per-carousel
  format (one format per trip keeps carousels consistent).

| Wave | Tasks |
|---|---|
| 35 | T53 core: slide format ∥ T55 assets: scene prompts + phrase bank ∥ T56 web: design foundation + theme |
| 36 | T54 core: groups + publication order ∥ T57 render/export: format sizes ∥ T65 web: Processing + Excluded |
| 37 | T58 core: captions ∥ T60 export-web: save layout, no originals ∥ T61 web: Review redesign |
| 38 | T62 web: Pick + trip settings ∥ T59 eval: captions on trips A, B, C → **owner gate (phrase bank)** |
| 39 | T64 web: save dialog + per-carousel save ∥ T67 core: caption fixes (owner gate 3.22.8.7) ∥ T68 spike: AI captions on-device vs cloud (3.23) → **owner gate (caption source)** |
| 40 | T63 web: caption row (caption source behind one function; AI integration = follow-up task after the T68 gate) |
| 41 | T66 cleanup, E2E, axe, docs → **owner gate (eye-check desktop + phone)** |
| 42 | T70 web: tile fix + size (prd 3.22.13.1–2) |
| 43 | T71 web: strip reorder + remove with undo (prd 3.22.13.3–4) → **owner gate (eye-check again)** |

- **Owner eye-check fixes (T70, T71, prd 3.22.13):** root cause of the distortion is the `bitmaprenderer` canvas keeping its
  default 300×150 size in `review/useLazyCanvas.ts` (ExcludedThumb already sets the size; PhotoViewer sizes by style). Tile
  constants live in `review/tiles.ts` (`TILE_WIDTH_PX` 160, phone 128, original 120–214) and the `TILE` class of
  `review/CarouselRow.tsx`. Strip drag = a new hook `review/useStripDrag.ts` (pointer state machine: idle → pressed →
  dragging; mouse threshold 6 px, touch long-press 400 ms / 8 px slop; preview order via CSS `order` like the row drag; edge
  auto-scroll via rAF) and a pure helper `review/stripDrop.ts` (`dropIndex(pointerX, tileRects)`) unit-tested. Remove = ×
  in `SlideThumb` tile wrapper of the strip; undo = snapshot of `overrides.carousels[key]` before `removeSlide`, restored by
  a new `edits.ts` `restoreCarousel(o, key, entry | undefined)`. `components/ui/Toast.tsx` gets an optional
  `action: { label, onClick }` (pointer-events on the pill only) and `durationMs` 5000 for this toast. T70 → T71 sequential
  (same files). T69 polish stays separate.


## MVP-1.9 — Undo/redo, browser downloads, download progress (prd 3.24)
- **No new dependencies.** Downloads reuse `apps/web/src/export/download.ts` (`<a download>` + object URL) and the
  existing ZIP path of `runCarouselSaveJob` (`destination.kind = 'zip'`); folder flow kept only in the save-all dialog.
- **History lives in the store**, not in components: a pure helper `apps/web/src/app/history.ts`
  (`HistoryState<T> = { past: T[]; future: T[] }`, `push(limit)`, `undo`, `redo`, `clear`; snapshot type
  `{ overrides: PlanOverrides; settings: RebuildSettings }`) unit-tested in node; `store.ts` records a step inside
  `setOverrides` and `changeSettings` (rebuild path only), clears on re-ingest/new run/cancel/reset, and exposes
  `canUndo/canRedo/undo/redo`. Undo of a settings step goes through `d.rebuild(withOverrides(session, o), settings)`
  so the plan stays deterministic (same inputs + seed + overrides → same plan).
- **Shortcuts:** one hook `apps/web/src/app/useUndoShortcuts.ts` mounted by Review and Excluded screens; it skips
  editable targets and open overlays (an `overlayOpen` check: `[role="dialog"][aria-modal="true"]` or the overlay
  registry in `components/ui/overlay.ts` if it exposes one).
- **Per-carousel download:** `carouselSaveTarget` loses `'directory'`; `useCarouselSave` keeps the built blob +
  revoke for 60 s (`REDOWNLOAD_MS`) for «Скачать снова»; released via `trackResource` on reset and on unmount.
- **Progress bar:** a small shared `components/ui/ProgressBar.tsx` used by the row and the save-all dialog.

Waves: **45** — T72 (store history) ∥ T74 (downloads + progress; disjoint files except `ru.ts`, each task adds only its
own key block). **46** — T73 (undo UI + shortcuts + strip toast via `undo()`; needs T72).

## MVP-1.10 — Analysis speed: decoding off the main thread (prd 3.25)
- **No new dependencies.** Comlink (already used) for the decode worker; mediabunny `EncodedPacketSink` for key-frame posters.
- **Where:** `packages/analysis-web` (it already owns the decoder service and its stats). New:
  `src/decode.worker.ts` (thin Comlink expose, like `metrics.worker.ts`), `src/decodeWorkerMain.ts` (API over the existing
  in-thread `createAnalysisDecoder`: one instance per worker, so HEVC slots / `AnalysisConcurrency` / lazy HEIC decoder live
  in the worker unchanged), `src/decodeClient.ts` (`createWorkerAnalysisDecoder(options)` implementing `AnalysisDecoder`).
  `analysisServices.ts` picks the worker client and falls back to `createAnalysisDecoder` when the worker cannot start.
- **Protocol:** one long-lived worker, not a `WorkerPool` (a pool would split the HEVC budget; `WorkerPool` also kills a
  worker on abort, which here would drop every in-flight decode). Each call carries a numeric `callId`; the worker keeps an
  `AbortController` per call; `abort(callId)` aborts it. Replies: `{ result, stats }` with bitmaps via `Comlink.transfer`.
  `Tier1Result.decodePrimary` (a closure) becomes a worker call `decodePrimary(callId of the tier-1 call)`: the worker keeps
  the pending primary closure keyed by that id until it is consumed, aborted or the item finishes (`dropPrimary`).
- **Fallback detection:** a `ready()` ping with a 5 s timeout at creation; failure → in-thread decoder for the whole run.
- **Stats:** worker replies carry `{ heicPaths, posterStats, hevcQueue, concurrency }` snapshots (small objects); the client
  exposes the latest snapshot through the same `AnalysisDecoder` readonly fields (mutable objects updated in place so
  `performanceReport.ts` needs no change).
- **Poster:** `videoPoster.ts` `grab()` resolves the key packet timestamp ≤ target first, then `VideoSampleSink.getSample(keyTs)`.
- **Long tasks:** `apps/web/src/pipeline/mainThreadLoad.ts` (observer start/stop → `{ supported, count, totalMs, maxMs }`),
  wired in `runTrip.ts` around analysis, shown by `performanceReport.ts`; strings in `ru.ts`.
- **Measurement:** T78 re-runs `perf.spec` on `D:\VibeProjects\private\trip\Астана сентябрь 2026` (never committed) and
  records before/after in `docs/perf.md`. If decode is no longer the bottleneck, the next step (out of scope here) is CLIP
  thread count vs faces/metrics workers on 12 logical cores.

Waves: **47** — T75 (decode worker; analysis-web) ∥ T76 (key-frame poster; media-web videoPoster) ∥ T77 (long tasks +
report wording; apps/web). Disjoint files. **48** — T78 (perf re-run + docs; main session).
