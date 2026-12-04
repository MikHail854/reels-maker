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
| `onnxruntime-web` | MIT | Image embedding model + aesthetic head (WebGPU → WASM) | 3.2.1, 3.3, 3.5 |
| Embedding model (CLIP-class, chosen in T3) | to be verified in T3 (OpenAI CLIP: MIT; SigLIP: Apache-2.0; MobileCLIP: check) | duplicates, zero-shot junk, aesthetics | 3.3–3.5 |
| LAION aesthetic predictor head | MIT | aesthetic score | 3.5 |
| `@mediapipe/tasks-vision` (Face Landmarker) | Apache-2.0 | faces, smile, eyes | 3.2.2, 3.5, 3.8 |
| `client-zip` | MIT | streaming ZIP (store) | 3.12.1 |
| File System Access API | platform (Chromium) | directory export, sorted originals | 3.12 |
| `idb` | ISC | IndexedDB wrapper for the cache | 3.9 |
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

## 3. Decisions pending on Phase 0 (recorded here after T2/T3)

| Question | Options | Task |
|---|---|---|
| Embedding model | CLIP ViT-B/32 int8 / SigLIP-base / MobileCLIP-S0/S1: speed × quality × license | T3 |
| Duplicate/junk thresholds (3.3, 3.4) | Calibrate on the real trip set; update prd | T3 |
| Embedded thumbnails good enough for tier 1? | yes / partly (min size) / no → downscaled decode | T2, T3 |
| HEIC in Chrome: libheif speed | acceptable / tier-1 via thumbnail only / "best in Safari" note | T2 |
| Directory export in Safari/Firefox | none → ZIP only (expected) | T2 |
| Face Landmarker vs Face Detector | speed vs smile/eyes | T3 |
| Analysis throughput target (prd §5) | confirm or revise | T2, T3 |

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
   └─ components/ ChapterCard · CarouselEditor · SlideThumb · AlternatesDrawer · LookPicker · ProgressStages · ErrorBanner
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
