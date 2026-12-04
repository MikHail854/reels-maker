# Trip Pack (repo: reels-maker) — Project Context

## Essential Context
Web app (then Android/iOS). The user gives us a **whole trip** (up to 3000 photos/videos). We cull junk and duplicates,
split the trip into chapters (days/places/events), and build a **ready content pack**: MVP-1 = carousel posts (4:5 JPEG, one look)
plus sorted best originals; MVP-2 = reels per chapter + a "whole trip" reel.
All processing is **in the browser**: no accounts, no server, files never leave the device. A Java (Spring Boot) backend comes after the MVP.

- Requirements (Phase 0 + MVP-1): `.claude/tasks/prd.md` · Architecture: `.claude/tasks/planning.md` · Tasks: `.claude/tasks/tasks.md`
- MVP-2 reels engine (draft spec): `.claude/tasks/prd-reels-draft.md`
- Progress report: `.claude/tasks/report.html` (data: `report-data.js`)
- All phases, product decisions, competitors: `docs/roadmap.md`
- Skills/agents and the dev process (human-readable guide): `docs/ai-workflow.md`
- Status: planning done; implementation not started (Wave 1 = T1 scaffold; gate after wave 2 = Phase 0 spikes).

## Tech Stack
TypeScript (strict, ESM) · pnpm workspaces + Turborepo · React 19 + Vite + Zustand + Tailwind · Web Workers + Comlink ·
exifr · mediabunny + WebCodecs (video metadata/poster; full video pipeline in MVP-2) · libheif-js (HEIC fallback) ·
ONNX Runtime Web (CLIP-class embeddings, aesthetics, zero-shot) · MediaPipe Tasks Vision (faces) · WebGL2 (slide renderer, 3D LUT) ·
client-zip + File System Access (export) · IndexedDB (`idb`) cache · zod · Vitest (unit + browser mode) · Playwright ·
Python in `tools/` (GeoNames dataset, prompt embeddings, LUTs; offline only).

## Architecture
```
apps/web               UI (pick → processing → review → excluded → export) + pipeline orchestration
packages/core          PURE TS decisions: junk rules, quality, duplicates, chapters, geo lookup, carousel, framing, TripPlan — no DOM/WASM
packages/media-web     capabilities, picking (folder/dnd), ingest + metadata, partial hash, image decode (tiers, HEIC), video poster
packages/analysis-web  worker pool, metrics, embeddings/zero-shot/aesthetics, faces, IndexedDB cache, analyzeTrip
packages/render-web    WebGL2 slide renderer (crop/fit-blur, color, LUT) — video compositor added in MVP-2
packages/export-web    ZIP / directory export, carousels JPEG, sorted originals
packages/assets        LUTs, ML prompts + model notes, GeoNames grid (CC-BY), licenses
spikes/, tools/        Phase 0 benchmarks; offline scripts
```
Central contract: **TripPlan** (zod schema in `packages/core/src/types/plan.ts`) + user **overrides**: core builds it from features;
UI renders and edits it; export executes it. MVP-2 adds an **EDL** per reel. Pipeline: pick → ingest (metadata, exact dups) → tier-1 analysis
(thumbnail: dHash, embedding, zero-shot, aesthetic) → early junk → tier-2 (512 px: sharpness, exposure, faces) → junk → near-dups →
chapters → carousels → TripPlan → review → export.

## Build
(available after T1)
```
pnpm i            # install
pnpm dev          # web app (COOP/COEP headers enabled)
pnpm build
pnpm lint && pnpm typecheck && pnpm test
pnpm --filter <pkg> test
pnpm e2e          # Playwright
```

## Key Entities
`MediaItem`, `ItemFeatures`, `TripPlan`/`Chapter`/`Carousel`/`Slide`, `ExcludeReason`, `PlanOverrides`, `Look`, `AppError`/`ErrorCode` (prd §4). MVP-2: `Edl`/`Shot`.

## REST Controllers
None — client-only MVP. (Backend API is planned in roadmap Phase 6.)

## DB Migrations
None — no server database. Browser IndexedDB stores the analysis cache and plan overrides; bump `ANALYSIS_VERSION` when features change.

## AI Assistant Rules
**This project is TypeScript. The global Java/Unity routing (java-developer, code-reviewer, test-quality-reviewer,
unity-*) does NOT apply here.** Use the project-level tooling instead:

| Purpose | Use |
|---|---|
| Feature lifecycle (`/implement-feature`, "реализуй", "продолжай") | skill `reels-feature` |
| Coding rules (load before writing/reviewing code) | skill `reels-conventions` |
| Media domain knowledge (images/HEIC/EXIF, WebCodecs, WebGL, HDR, ML, export) | skill `reels-media-pipeline` |
| Writing code for a task (parallel tasks of a wave) | agent `reels-developer` |
| Code review (after implementation) | agent `reels-code-reviewer` |
| Test review (only after code review APPROVED) | agent `reels-test-reviewer` |

Other rules:
- Never embed copyrighted music into exports; only CC0/royalty-free assets with licenses recorded.
- No user media, thumbnails, coordinates or metadata leave the device in the MVP; exported JPEGs carry no metadata.
- **User files are read-only on every platform:** never modify, move, delete or overwrite originals. Any feature that would touch them needs an explicit product decision (opt-in, off by default, confirmation).
- The real trip test set lives in `fixtures/private/` (git-ignored) and is never committed.
- AGPL/GPL dependencies are forbidden in shipped code.
- Keep `docs/roadmap.md` updated when scope moves between phases.
- Answer the user in Russian; code, comments and docs in English.
