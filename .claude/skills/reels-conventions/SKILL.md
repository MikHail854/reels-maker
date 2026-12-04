---
name: reels-conventions
description: Coding rules for the reels-maker monorepo (TypeScript, React, Vite, pnpm, Vitest, Playwright) — package boundaries, core purity, error model, workers, resource lifecycle, i18n, licensing, test conventions. Load before writing, modifying, or reviewing any code in this repository.
---

# Reels Maker — Coding Conventions

Source of truth for requirements: `.claude/tasks/prd.md`. Architecture: `.claude/tasks/planning.md`.
If code and these rules disagree, the rules win; if the PRD and these rules disagree, stop and ask.

## 1. Repository layout and boundaries

```
apps/web                 React UI + pipeline orchestration (may import every package)
packages/core            PURE TS decisions: junk rules, quality, duplicates, chapters, geo lookup, carousel,
                         framing, TripPlan + overrides (MVP-2: shot scoring, selection, ordering, music math, EDL)
packages/media-web       capabilities, picking, ingest + metadata, partial hash, image decode (tiers, HEIC), video poster
packages/analysis-web    worker pool, metrics, embeddings/zero-shot/aesthetics, faces, IndexedDB cache, analyzeTrip
packages/render-web      WebGL2 slide renderer (MVP-2: video compositor, preview player, MP4 exporter)
packages/export-web      ZIP / directory export, carousel JPEGs, sorted originals
packages/audio-web       MVP-2: own-track beat detection, audio mix
packages/assets          LUTs, ML prompts/model notes, geo dataset, music (MVP-2), licenses (data only, no logic)
spikes/*                 throwaway benchmark pages (Phase 0) — not imported by anything
tools/*                  offline scripts (Python allowed), never shipped
fixtures/media           small licensed test files (committed) · fixtures/private — real trip set (git-ignored, never committed)
```

Allowed import direction (enforced by ESLint `no-restricted-imports`):
- `core` → nothing but `zod`. **No DOM, no `window`, no WebCodecs, no WebGL, no Workers, no WASM, no `File`/`Blob`, no IndexedDB.**
  Data (geo dataset, prompt embeddings) is injected as `ArrayBuffer`/typed arrays.
  `tsconfig` of `core` has `"lib": ["ES2022"]` (no `dom`). Reason: core is reused in React Native (Hermes has no WASM), by the reels engine and as the reference logic for the future Java backend.
- `*-web` packages → `core` (+ their own 3rd-party libs). Allowed cross-imports: `analysis-web` → `media-web` (decode), `export-web` → `render-web` (slide render), MVP-2: `render-web` → `audio-web` (mix).
- `apps/web` → everything.
- Nothing imports from `apps/*` or `spikes/*`.

## 2. TypeScript

- `strict: true`, `noUncheckedIndexedAccess: true`, `exactOptionalPropertyTypes: true`, `verbatimModuleSyntax: true`.
- ESM only. Named exports only (no `export default`, except React lazy screens if needed).
- No `any`. Use `unknown` + narrowing; zod at every untrusted boundary (catalog.json, EDL, worker messages, presets).
- Prefer `type` for data shapes, `interface` only for implementable contracts (e.g., `FrameSource`).
- Data objects are immutable (`readonly`, `ReadonlyArray`); core functions are pure: same input → same output.
- Randomness in core ONLY via the seeded RNG (`packages/core/src/rng.ts`). `Math.random()` and `Date.now()` are forbidden in core.
- Units in names: `durationSec`, `startSec`, `offsetMs`, `sizeBytes`, `widthPx`. Normalized values `0..1` are documented in JSDoc.
- Numeric constants from the PRD (thresholds, weights, limits) live in one place per package (`constants.ts` or the preset), named and commented with the PRD reference: `// prd 3.5.1`.
- Naming: files `camelCase.ts`, React components `PascalCase.tsx`, workers `*.worker.ts`, tests `*.test.ts` / `*.spec.ts` (Playwright).
- Functions ≤ ~50 lines; split by PRD step. A module per PRD step is the default.

## 3. Error model

- All expected failures are `AppError` with an `ErrorCode` from `packages/core/src/types/errors.ts` (codes = prd §4). Never throw strings or bare `Error` for expected cases.
- Per-file problems (unsupported format/codec, decode failure) do NOT abort the run: they are attached to the file's status and the pipeline continues.
- Degradable failures (`E_MODEL_LOAD_FAILED`) produce a warning and a degraded result, not a failure.
- Unexpected errors are wrapped into `E_INTERNAL` with `cause` and logged once (`console.error`) with an error id.
- Cancellation: every long operation takes an `AbortSignal`; on abort throw `AppError('E_CANCELLED')` after releasing resources.
- UI messages come only from `apps/web/src/app/i18n/ru.ts` keyed by `ErrorCode`. No user-facing strings inside packages.

## 4. Resources and performance (non-negotiable)

- Every `VideoFrame`, `ImageBitmap`, `AudioData` is closed in a `finally` (or handed off with clear ownership — document "takes ownership" in JSDoc).
- Decoders/encoders are `close()`d on success, error, and abort. Object URLs are revoked. Workers are terminated on reset.
- Backpressure: never enqueue to a decoder while `decodeQueueSize > 4`; ≤ 8 open frames per source.
- Never read a whole video into memory (`arrayBuffer()` on a large `File` is forbidden). Use streaming readers (mediabunny `BlobSource`).
- Heavy work (metrics, faces, HEIC decode) runs in Web Workers, not on the main thread. Transfer, don't copy (`Transferable`, `Comlink.transfer`).
- Models, LUTs, libheif are lazy-loaded and cached.
- See skill `reels-media-pipeline` for the media-specific patterns.

## 5. React / UI

- Function components + hooks. State in Zustand (`apps/web/src/app/store.ts`); components select minimal slices.
- No media processing inside components — call `apps/web/src/pipeline/*`.
- Tailwind for styling; mobile-first, works from 360 px width.
- All strings via `t('key')` from the RU dictionary. Accessible: buttons are `<button>`, inputs labelled, focus visible.

## 6. Dependencies and licensing

- Allowed licenses for shipped code: MIT, Apache-2.0, BSD, ISC, MPL-2.0, LGPL (only as separately loaded wasm/dynamic). **AGPL/GPL are forbidden** (e.g., essentia.js, aubio, Ultralytics YOLO).
- Adding a dependency: check its license and bundle size; record it in `planning.md` §1 if it is not there.
- Music/LUT/model assets: license recorded in `packages/assets/**/LICENSES.md`. Copyrighted music is never embedded into exports.

## 7. Tests

- **Unit (Vitest, node env):** everything in `packages/core`. Target ≥ 90% line coverage for core. Deterministic: fixed seeds, synthetic features built by small factory helpers in `test/factories.ts`.
- **Browser tests (Vitest browser mode, Chromium via Playwright):** `*-web` packages that need WebCodecs/WebGL/Workers; use files from `fixtures/media/`.
- **E2E (Playwright):** `apps/web/e2e/*.spec.ts`; verify exported MP4 by parsing it (mediabunny), not by file size.
- **Privacy in tests:** never commit files from `fixtures/private/`; tests that need the real trip set are skipped when the folder is absent and are never part of CI.
- **Golden images** for the renderer: `packages/render-web/test/golden/*.png`, compare with a tolerance (pixelmatch), update only intentionally.
- Test names: `describe('<unit>')` + `it('<does what> when <condition>')`. One behavior per `it`. Arrange/Act/Assert separated by blank lines.
- Every PRD rule implemented in a task has at least one test referencing it in a comment: `// prd 3.7.4`.
- Each `ErrorCode` the code can raise has a test that triggers it.
- No `sleep`/timeouts for synchronization; await events/promises. No network in unit tests.
- Fixtures: small (< 5 MB each), self-made or with a license noted in `fixtures/media/README.md`.

## 8. Formatting, commits, docs

- Prettier defaults (printWidth 100, singleQuote). ESLint must pass with zero warnings.
- JSDoc on every exported function of `core`: what, units, PRD reference.
- Commits: Conventional Commits (`feat(core): ...`, `fix(render-web): ...`), one task per commit when possible, task id in the body (`Task: T12`).
- Done means: `pnpm lint && pnpm typecheck && pnpm test` green for touched packages.
