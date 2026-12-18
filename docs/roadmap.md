# Trip Pack (repo: reels-maker) — Roadmap

**Product:** the user gives us the whole trip (hundreds to thousands of photos and videos). We cull junk and duplicates,
split the trip into chapters (days/places/events) and return a ready content pack: carousel posts and reels with one
consistent look. Platforms: web → Android/iOS. Pivot to "Trip Pack" decided on 2026-12-04.

| Phase | Name | Status | Details |
|---|---|---|---|
| 0 | Spikes: image I/O throughput, ML quality/speed | done | `.claude/tasks/prd.md`, `tasks.md` (T1–T3) |
| MVP-1 | Trip culling → chapters → carousels per chapter + "Итоги поездки" (web) | done (2026-12-07; deploy pending Cloudflare secrets, perf in `docs/perf.md`) | `.claude/tasks/prd.md`, `tasks.md` (T4–T22) |
| MVP-1.1–1.3 | Selection rework after the real-trip test: eval, subjects, strangers, floor, order, cover options | done (2026-12-08) | `.claude/tasks/prd.md` 3.14–3.16, `tasks.md` (T23–T37) |
| MVP-1.4 | Export quality: full-quality slides (up to 2160×2700, q 0.95), originals in the ZIP in parts | done (2026-12-08; originals export dropped in MVP-1.8) | `.claude/tasks/prd.md` 3.17, `tasks.md` (T38–T39) |
| MVP-1.5 | Dense chapters: a dense day splits into episodes (time gaps, moves), per-chapter quality floor | done (2026-12-08; owner gate T43 open) | `.claude/tasks/prd.md` 3.18, `tasks.md` (T41–T43) |
| MVP-1.6 | Adding photos to a carousel: from alternates or any photo of the trip, up to 20 slides | done (2026-12-08) | `.claude/tasks/prd.md` 3.19, `tasks.md` (T45–T46) |
| MVP-1.7 | Auto-enhance (levels, shadows/highlights, contrast, WB, vibrance) + one style per carousel, on/off per trip/carousel/photo, strength; date range under «Дополнительно» | date range done; auto-enhance **parked** 2026-12-09 (built, hidden by `FEATURES.autoEnhance`; redesign: scene-adaptive, labelled eval — tasks.md T52) | `.claude/tasks/prd.md` 3.20–3.21, `tasks.md` (T47–T52) |
| MVP-1.8 | Redesign (variant A, light/dark), slide formats 4:5/3:4/1:1/original, day groups + publication order, per-carousel save + save-all (originals export dropped), offline caption drafts | built (2026-12-10; T53–T67, cleanup/E2E/axe T66); owner eye-check on desktop and phone pending; AI captions spike T68 parked | `.claude/tasks/prd.md` 3.22, `tasks.md` (T53–T66) |
| MVP-1.9 | Undo/redo of review edits (50 steps, Ctrl+Z), per-carousel save = browser ZIP download, download progress bar | built (2026-12-11; T72–T74); owner eye-check pending | `.claude/tasks/prd.md` 3.24, `tasks.md` (T72–T74) |
| MVP-1.10 | Analysis speed: all decoding in one decode worker (fallback in-thread), video poster = key frame ≤ 10 %, main-thread long tasks + decode backend in the perf report | built (2026-12-17; T75–T78): Astana trip 61.9 → 57.1 s like-for-like; owner re-run in own Chrome pending; next bottleneck CLIP | `.claude/tasks/prd.md` 3.25, `docs/perf.md` |
| MVP-2 | Reels: per chapter + "Итоги поездки" | backlog; **first release is photo-only without reels** (owner 2026-12-18): video ingest/clips and the «Рилсы» section are built but hidden by `FEATURES.video` / `FEATURES.reels` (apps/web/src/app/features.ts), resume after the release | draft spec `.claude/tasks/prd-reels-draft.md` + below |
| 3 | Official track recommendation + AI extras | backlog | below |
| 4 | Editor and formats | backlog | below |
| 5 | Mobile apps | backlog | below (may move before 6 — see note) |
| 6 | Java backend | backlog | below |

## Open questions

- **Product name:** not decided; options, criteria and the rename checklist are in `docs/naming.md`.
- **Embedding model licence (review before public launch or fundraising):** MVP ships OpenAI CLIP ViT-B/32 (MIT licence; the model card calls
  "deployed use" out of scope — non-binding, accepted by the owner on 2026-12-06). Before launch: get a legal opinion or switch to an
  Apache-2.0 model (SigLIP B/16: ≈2.3× slower, no aesthetic head → train one, re-label and re-calibrate prd 3.3–3.4; see `docs/spikes/ml.md`).

## Product decisions (fixed)

- Core value: **sorting through a whole trip** (culling, duplicates, chapters) + ready posts. Reels build on the same analysis.
- MVP: all processing **in the browser**. No accounts, no server, files never leave the device. Exported JPEGs carry no metadata.
- **User files are read-only on every platform:** we never modify, move or delete them. Culling only marks items in our plan.
  Any deletion feature is opt-in only (see Phase 5) and needs a separate product decision.
- After the MVP, a **Java backend (Spring Boot)** — almost certainly.
- Frontend: React + TypeScript + Vite monorepo. `packages/core` is pure TS: reused in React Native, by the reels engine, and as the reference for the backend.
- Music (MVP-2): a built-in royalty-free library + the user's own track. **Copyrighted music is never baked into exports.**
- Monetization idea: free tier (1–2 carousels + 1 reel per trip) → paid full pack.

## Differentiation (competitor analysis of 2026-12-04)

- CapCut AutoCut (not available on web), Instagram Edits "First Draft" + beat markers (2026), InShot (AI Cut, subtitles):
  they edit **what the user already picked**.
- Apple/Google Photos group trips into "memories", but do not produce ready social posts.
- InSound / vidIQ: music matching only.
- Ours: **whole trip in → ready pack out** (culling + chapters + carousels + reels), privacy (local processing, no upload
  of tens of GB), and later the official-track recommendation with timing. Risk: big players add features quickly,
  so the culling/chaptering quality and the end-to-end pack are the moat.

---

## MVP-2 — Reels

- Reels engine per `prd-reels-draft.md` (revise first): video analysis (2 fps metrics, faces, scene cuts), candidate shots,
  selection, order (hook, energy arc), music library + own track, beat-synced EDL, WebGL compositor, WebCodecs MP4 export, preview.
- Inputs come from the MVP-1 plan: **one reel per chapter** (its kept photos + videos) and a **summary reel "Итоги поездки"**:
  the top moments of the whole trip, the same idea as the summary carousel (prd 3.7b). Every chapter is represented by its strongest moments
  (coverage first, then the best remaining with a per-chapter cap), the order is chronological, and there is a hook shot first.
  Default length is 30–60 s, longer than the chapter reels (15–30 s).
- Reuse: MVP-1 features (embeddings, faces, quality), IndexedDB cache, looks (the same LUTs for video), chapters.
- New risks (from the original analysis): HEVC/HDR decode, AAC encoding support, memory on long videos. Run the video render spike at the start of MVP-2.
- Video in carousels (Instagram allows video slides): consider here.

## Phase 3 — Official track recommendation + AI extras

### 3.1 Recommendation of an official track with timing (key feature)
- Catalog of real tracks with metadata: start with a **curated list of ~200 tracks** (manual annotation: BPM, mood,
  energy, `hookStartSec`); automate later via APIs.
- Sources: Deezer API (BPM, 30 s previews), Last.fm (tags), GetSongBPM. Spotify `audio-features` is closed for new apps
  (since 2024-11). **Check each source's terms before starting.**
- Matching: mood/energy of the reel (embeddings + zero-shot tags) ↔ track attributes. No LLM-invented songs.
- The reel is cut **to the beat grid of the recommended track** starting at `hookStartSec`; preview plays the video with the 30 s preview.
- Export: **MP4 without that track** + an instruction card: "Track X — artist Y, start at 0:47", copy button.
- Limitation: the user picks the fragment manually on the platform; we show the exact timing and a short guide per platform.

### 3.2 AI extras
- Captions per carousel/reel with a small LLM (on-device if feasible, otherwise backend). MVP-1.8 ships offline caption drafts from a hand-written phrase bank, no hashtags (owner decision 2026-12-09). Owner gate 2026-12-10: generated human-like text wanted → MVP-1.8 spike T68 compares on-device vs cloud (prd 3.23); integration follows the owner choice. Spike parked 2026-12-10 by the owner (later; partial work in git stash).
- Stories format (9:16) from chapters; map/route slide for the trip.
- Saliency-based crop when there are no faces.
- Keep the original audio of clips with speech (VAD), ducking music under speech; auto subtitles (Whisper tiny/base).

## Phase 4 — Editor and formats

- Reel timeline editing: reorder/replace/delete shots, trim, swap track/style/duration, lock shots + regenerate.
- Per-photo manual sliders (light, shadows, contrast, warmth) and crop on top of MVP-1.7 auto-enhance; text overlays and titles.
- Auto-suggest the trip date range when a whole gallery is picked (MVP-1.7 moved the manual range under «Дополнительно»).
- Chapter editing: split a chapter at a chosen photo, merge neighbouring chapters (overrides); covers dense days that MVP-1.5 episodes do not split (one place, continuous shooting).
- Saved projects (drafts) in IndexedDB/OPFS, including persisted file handles where supported.
- UI localization (EN and others).

## Phase 5 — Mobile apps (Android/iOS)

- **This product fits mobile best:** "pick a trip by date range" straight from the gallery, no file transfer at all.
  Consider doing this phase **before** the backend.
- React Native / Expo; `packages/core` used directly.
- Native modules for decoding/rendering (AVFoundation / Media3 Transformer), ML via ONNX Runtime Mobile / MediaPipe native.
  Hermes has no WebAssembly, so browser ML will not carry over.
- Background processing of large libraries, share to Instagram/TikTok.
- Default: **the app never touches the user's files**, on mobile too. It only reads.
- Parked idea, low priority, needs a separate decision: "delete duplicates from the device". Only behind a checkbox that is **off by default**
  plus an explicit question «Хотите удалить с устройства найденные дубли?» with the list and count shown. Only items marked as duplicates qualify,
  and they go to the system "Recently Deleted" (restorable ~30 days). Never automatic, never junk/other categories without a separate choice.
  The web version never deletes anything.

## Phase 6 — Java backend (Spring Boot)

- Accounts, cloud projects, sharing, payments.
- Server-side rendering (FFmpeg + the same EDL/TripPlan) as a fallback for weak devices and unsupported codecs.
- Server-side ML for heavier models (ONNX Runtime Java); the track catalog for Phase 3.1; licensing administration.
- Job queue, S3-compatible storage with short retention (privacy).
- `packages/core` logic: a Node service next to it, or a port of the key algorithms verified on the same fixtures.
