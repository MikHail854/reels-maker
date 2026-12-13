# Brief for Codex: video, reels and music (MVP-2)

- **Date:** 2026-12-13
- **Status:** draft, waiting for the owner's answers to the questions in section 3
- **Reader:** Codex, working in this repository as the implementing agent
- **Product owner language:** Russian. Talk to the owner in Russian; write code, comments and docs in English.

## 1. Goal

Today Trip Pack turns a whole trip into photo carousels. Videos are only placed into chapters by time and GPS,
with one poster frame each. Four global tasks:

| # | Task | Result for the user |
|---|---|---|
| G1 | Understand video | The app knows which moments of every clip are good and which are junk |
| G2 | Best video moments in carousels | A carousel mixes photos and short video clips |
| G3 | Reels | A vertical MP4 per chapter plus one for the whole trip, built from photos and videos, cut to music, modern enough to post without shame (section 6.3) |
| G4 | Music | For every carousel and reel: a suggested track and the exact start moment, with an in-app preview |

## 2. Read first and rules

Read in this order:

1. `.claude/CLAUDE.md`: project context and commands. Its Claude agents and skill commands do not exist in Codex; use
   the skill files below as plain documents and review your own diff against them.
2. `.claude/skills/reels-conventions/SKILL.md` and `.claude/skills/reels-media-pipeline/SKILL.md`.
3. `.claude/tasks/prd.md` sections 2–5 (current contracts), `.claude/tasks/planning.md`.
4. `.claude/tasks/prd-reels-draft.md`: the old reels spec. Sections 2.3 and 3.5–3.13 are the starting point for G3.
   Its ingest and limits (50 files) are obsolete: the current limit is 3000 files per trip.
5. `docs/roadmap.md`, `docs/spikes/images.md` (measured facts about the owner's real videos).

Rules that are easy to break here:

- **Never open, list or copy `fixtures/private/`.** It holds the owner's real photos and videos. Use synthetic or
  openly licensed clips in `fixtures/media/`. For real-trip measurements, write a script that outputs aggregates only
  (counts, timings; no names, places or pixels) and ask the owner to run it.
- User files are read-only. No user media, thumbnails, coordinates or metadata leave the device.
- Exported files carry no metadata: no GPS, camera model or original creation time in MP4 as well.
- Copyrighted music never gets into an exported file.
- `packages/core` stays pure TypeScript: scoring, selection, ordering, beat maths and the EDL go there; decoding,
  rendering and audio go into the `*-web` packages. New package: `packages/audio-web`.
- Never load a whole video into memory. Close every `VideoFrame` and `AudioData`.
- No AGPL/GPL dependencies. Record the licence of every new library, model and audio file.
- New work sits behind flags in `apps/web/src/app/features.ts` until the owner accepts the stage.
- Work on a separate branch, one commit per task. Do not push, deploy or merge without the owner's request.

## 3. Questions for the owner

Until answered, work with the default. Do not build past a stage that depends on an open question marked **blocking**.

| # | Question | Default | Blocks |
|---|---|---|---|
| Q1 | What is a "video moment" in a carousel? | A short video clip (MP4 slide), with a switch to "still frame" (JPEG) per slide | — |
| Q2 | Original sound of clips? | Off in reels; in carousel clips a per-clip toggle, off by default | — |
| Q3 | May the preview stream a track from an external music service? The service would see the user's IP and the track, but no trip data. | No. Preview only from our own library or a file the user picks | **blocking** for source D in section 7.3 |
| Q4 | Who fills and checks the catalogue of real tracks? Start moments must be found by listening. | The owner, with an annotation tool built in stage 5 | **blocking** for release of G4 |
| Q5 | May a reel contain royalty-free music from our own library when downloaded? The owner's request is "no download with music", and the reason given is copyright, which does not apply to this library. | No: all downloads are silent | — |

## 4. Order of work

Each stage ends with a short report and an owner check. Do not start the next stage before the owner accepts.

| Stage | Contents | Depends on |
|---|---|---|
| 0 | Spikes and the spec: section 8 | — |
| 1 | G1 video analysis | 0 |
| 2 | G2 video in carousels | 1 |
| 3 | G3 + G4a, first reel: one style, 5+ library tracks, beat-synced cuts, transitions, preview with music, silent export | 1 |
| 4 | G3 + G4a, complete: all styles, the summary reel, full library, the user's own file, music for carousels | 3 |
| 5 | G4b recommendations of real tracks: catalogue, matching, track card | 4, Q4 |

Music is part of the reels stage on purpose: the quality of an edit cannot be judged without the beat. Stage 3 makes one
style excellent before adding others.

Stage 0 first turns this brief into `.claude/tasks/prd-video.md` (numbered rules, error codes, limits) and adds tasks to
`.claude/tasks/tasks.md` in the existing format. The owner approves it before stage 1. Thresholds in this brief are
starting values to be calibrated, not final rules.

## 5. G1: understand video

**What exists:** `packages/media-web/src/videoMeta.ts` (duration, rotation, GPS, time), `videoPoster.ts` (frame at 10%),
`Chapter.videoIds`.

**Known input:** the owner's trip has 148 clips, all HEVC HDR (HLG), 144 of them rotated by 90°. Chrome and Edge decode
them in hardware; Playwright's Chromium cannot decode HEVC at all. A few posters per run fail at random because of hardware decoder
contention, so retries and a shared decoder limit already exist. Keep both.

**Requirements:**

1. Analyse in two passes, because scanning hours of 4K video in full is too slow:
   - cheap pass over every clip: sparse frames (about one per 1–2 s, key frames where possible), small size;
   - detailed pass over the promising parts only: about 2 frames per second, with motion and shake.
2. Per sampled frame reuse the MVP-1 features: sharpness, exposure, colour, dHash, CLIP embedding, aesthetics, faces.
   Add motion, camera shake and scene cuts.
3. Output **moments**: `{ itemId, startSec, endSec, peakSec, score, reasons, features }`, 1.5–8 s long, not overlapping,
   up to 5 per clip. `peakSec` is the best single frame.
4. Reject junk: pocket and floor shots, black frames, strong shake, long static scenes with nothing in them, screen recordings.
   Every rejected clip gets a reason the user can see and undo, the same as photos.
5. Remove repeats between moments, and between moments and photos of the same scene (the user often films and shoots
   the same thing). Prefer the version with better quality.
6. The quality lesson from photos applies: people from the trip and the variety of the day matter more than
   pretty food and signs. Read prd 3.14–3.16 before writing the score.
7. Cache results in IndexedDB per clip. Give video its own analysis version: raising the photo `ANALYSIS_VERSION`
   would make every user re-analyse all photos.
8. Analysis runs in workers, can be cancelled, resumes from the cache and shows progress. Photo carousels are
   usable before the video analysis finishes.

**Done when:**

- A moment can be opened and played from the review screen at its exact start and end.
- An unsupported or broken clip is skipped with a reason and never stops the run.
- Cancelling leaves no open decoder or frame (covered by a test).
- Speed and memory on the owner's trip are measured, and the target is agreed in stage 0.
- The owner looks at a blind sheet of chosen and rejected moments. Target: at least 70% of chosen moments are "would post".

## 6. G2 and G3: video in carousels and reels

### 6.1 Carousels with video (G2)

1. A slide becomes one of two kinds: photo (as now) or video `{ itemId, startSec, endSec, crop, muted }`.
   Maximum one moment per clip in a carousel, so slide ids stay unique.
2. This changes the central contract (`packages/core/src/types/plan.ts`), where videos are "never slides". Raise the plan
   version and migrate saved overrides; existing user edits must survive.
3. Automatic choice: a moment must beat the photo it would replace. Start with at most 1 video per 4 slides. The cover
   stays a photo. A chapter without good moments gets no video.
4. Clip length 3–8 s by default. The user can move the start and end, add, remove, replace, reorder, and switch to a still frame.
   All edits work with undo/redo.
5. Export: photos as JPEG, clips as MP4 (H.264, SDR) with the same aspect ratio as the other slides. One ZIP, numbered in order:
   `01.jpg`, `02.mp4`, `03.jpg`.
6. Check current Instagram and TikTok limits for mixed carousels (length, size, aspect ratio, music support) in official docs
   during stage 0 and put them in one constants file with a link and date.

**Done when:** a mixed carousel can be reviewed, edited, downloaded, and posted by the owner on a real phone without
re-cropping; carousels with no video export exactly as before.

### 6.2 Reels (G3)

1. Reels: one per chapter with enough material (15–30 s) and "Итоги поездки" (30–60 s). In the summary, every chapter is
   represented first, then the best remaining moments.
2. Material: moments from G1 plus selected photos with slow zoom or pan toward faces.
3. Structure: a strong first shot, then chronological order with a rise in energy, then a calm last shot.
   No near-identical shots next to each other.
4. The edit is described by an **EDL** (zod schema in `core`; draft in `prd-reels-draft.md` 2.3). Preview and export
   read the same EDL, so the user downloads what they saw. Same input and seed give the same EDL.
5. Picture: 9:16, 1080×1920, 30 fps. Crop follows faces smoothly. Correct rotation. HDR is tone-mapped to normal SDR, with no grey
   or burnt frames. The trip look (LUT) is the same for photos and video.
6. Every reel is built to a track from the start: by default the app picks one from our library. Changing the track rebuilds
   the cuts without a new analysis.
7. Edits in the first version: replace or remove a shot, change length, change style, generate another version.
   A full timeline editor is out of scope (roadmap phase 4).
8. Export: silent MP4 (H.264). Progress bar and cancel. If the browser cannot encode, say so clearly and keep the
   carousels working.

**Done when:**

- A 30 s reel exports in 60 s or less on the owner's laptop, and preview runs at 24 fps or more at 540×960.
- The exported file is parsed in a test: size, frame rate, duration, no audio track, no location metadata.
- The file plays on an iPhone and an Android phone and uploads to Instagram and TikTok.
- The quality gate of section 6.3 is passed.

### 6.3 Quality bar for reels

The owner's requirement: top-level, modern reels with transitions and music, not embarrassing to publish. A technically
correct slideshow is a failure of this stage.

**Rhythm**

1. Cuts land on beats, and the strongest shots land on strong moments of the track (drop, chorus, bar start).
2. Shot lengths vary with the music: short series on energetic parts, longer shots on calm ones. Equal lengths
   throughout are not allowed.
3. The first 1–2 seconds hook the viewer: the best shot, already in motion, no titles or fade from black.
4. The ending is deliberate: it finishes on a musical phrase, and loops cleanly to the start where the material allows.

**Transitions and movement**

5. Most joins are clean cuts on the beat. Transitions are accents, roughly 1 in 4–6 joins, at section changes of the track
   or the trip.
6. Starting set: match cut (similar shape, colour or movement), whip pan with motion blur following the camera direction,
   smooth zoom-through, speed ramp, short light flash, soft dissolve for calm styles. The transition depends on the two shots
   and the music; a random choice is not allowed.
7. Forbidden: page turns, cubes, star and heart wipes, spinning frames, bouncing photos, the same transition many times in a row.
8. Speed ramps and slow motion only where the source frame rate allows it without visible stutter.
9. Photos feel alive next to video: eased movement toward the subject, and quick photo series on the beat. No constant slow zoom
   on every photo. Depth effects only if faces and edges stay undistorted.

**Picture**

10. One colour mood for the whole reel; neighbouring shots match in brightness and white balance. Natural skin. No heavy filter.
11. Faces and the main subject are never cut off and stay clear of the areas covered by the Instagram and TikTok interface.
12. No blurred side bars when a good crop exists. No shaky, blurred or low-resolution shots, and no upscaled thumbnails.

**Styles**

13. Three styles with a clearly different edit, not just a different filter: **Dynamic** (fast, accents on the beat), **Cinematic**
    (longer shots, smooth movement), **Warm memories** (people, soft rhythm). The app suggests one from the material.
14. Before coding a style, write a one-page style guide: shot lengths, allowed transitions, movement, colour, suitable music.
    Base it on 10 or more current travel reels chosen or approved by the owner. Study their techniques; do not copy
    their footage, music or templates.
15. If a chapter has too little good material, make a shorter reel or none. A weak reel is worse than no reel.

**Quality gate (stages 3 and 4)**

- Automatic checks on the EDL: cuts are within one frame (33 ms) of a beat, transition share and repeats, shot-length variety,
  no near-duplicate neighbours, faces inside the safe area.
- Review the real result, not only the code: render test reels, inspect frames around every join, and watch them with sound.
  If Codex cannot watch or hear something, it says so and leaves it to the owner.
- The owner watches 5 reels made from a real trip, on a phone, with music, with no manual edits. Pass: at least 4 of 5 get
  "I would post this", and none has a broken join, a cut-off face or wrong colours.
- On the same material, the owner compares 3 of them blind with an automatic edit from a popular editor such as CapCut. Pass: ours is
  preferred or equal in at least 2 of 3.
- If the gate fails, improve the edit. Do not add styles, effects or settings to compensate.

## 7. G4: music

### 7.1 What the user gets

For each carousel and reel: a main suggestion and 2–4 alternatives. Every suggestion has a **track card**:

- track, artist, exact version (original, remix, sped up);
- start moment, for example `0:47`, and the end moment for a reel;
- one line on why it fits;
- buttons: copy the name, open a search in Instagram/TikTok/Spotify where a stable link exists;
- short steps for adding it on the platform.

The user can listen to the result in the app: a reel plays in sync from the start moment; a carousel flips its slides over the
music. **The downloaded file has no music.** A note by the download button says so and shows the track card.

### 7.2 Why "any track, straight away" is not simple

- Playing a song over a video needs permission even for a preview. Apple's terms for its 30-second iTunes previews
  [explicitly forbid synchronising them with video](https://performance-partners.apple.com/search-api) and caching them.
- Deezer gives 30-second previews, but its conditions for this use are not confirmed. Treat as forbidden until its
  [developer terms](https://developers.deezer.com/termsofuse) are read and, if needed, Deezer agrees in writing.
- Instagram's [publishing reference](https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-user/media)
  has no documented way to attach a chosen library track. TikTok's
  [photo post API](https://developers.tiktok.com/doc/content-posting-api-reference-photo-post) can add *recommended* music
  automatically; choosing a particular track is not confirmed.
- A 30-second preview may not contain the moment we recommend.

### 7.3 Sources of sound

Put all sources behind one `MusicSource` interface, so that a new one can be added without touching the reels engine.

| Source | Preview | In the download | When |
|---|---|---|---|
| A. Our royalty-free library (5+ tracks in stage 3, 30–50 in stage 4; modern sound, no stock "corporate" music; the owner approves each) | Full, in sync | No by default (Q5) | Stages 3–4 |
| B. A file the user picks from their device | Full, in sync; the file stays on the device | **Never** | Stage 4 |
| C. Recommended real track, card only | None in the app; opens on the platform | Never | Stage 5 |
| D. Licensed provider with popular music | Full, as the contract allows | As the contract allows | Later: contract, budget and backend |

**Proposed answer to "use any track":** source B gives this now. The user picks any audio file they have; the app finds the beat and the
best start moment, cuts the reel to it and plays it. The download is silent and comes with the start time to set on
the platform. For C, the user hears the reel with a library track of similar tempo and mood, clearly labelled
«похожий трек, не оригинал». If the user picks their own file of the recommended track, the preview becomes exact.

D is the real route to popular music with one click. Candidates found so far: Feed.fm (Feed Clips) and Soundstripe;
both descriptions come from the vendors and are unverified. In stage 0 prepare a one-page comparison (catalogue, rights by country, price,
backend needs). Do not sign up or send requests to vendors.

### 7.4 Choosing the track and the moment

1. Describe the content from existing analysis: mood, energy, pace, places, scenes, time of day, people.
2. Describe each track: tempo, beat grid, energy, mood, genre, language, explicit lyrics, good start moments.
3. Match in `core` with clear, testable scoring. Avoid suggesting one track for every carousel of the trip.
4. For sources A and B, compute the start moment from the audio: energy rise or chorus, snapped to a bar, with enough
   track left for the reel.
5. For source C, use only checked catalogue entries. **Never let a language model invent tracks, versions or start times.**
   Every entry records who checked it and when, and the exact version listened to. Build a small local tool to play a
   file, mark the start moments and save the entry.
6. The catalogue ships as a static file with the app. Matching runs on the device, so nothing about the trip is sent.
7. Platforms may offer a different cut of the song or not offer it in the user's country. The card shows a text cue
   as well as the time («с начала припева»), and the alternatives cover missing tracks.
8. The current security policy (`apps/web/build/securityHeaders.ts`) blocks all external connections. Do not loosen it for
   music unless Q3 is answered "yes".

**Done when:**

- Preview sound and picture stay within 50 ms of each other over 60 s, including after a seek.
- Automated tests prove that no export path writes an audio track from source B, C or D.
- The owner listens to at least 10 carousels/reels: in 7 of 10, one of the suggestions fits.
- For 10 catalogue tracks, the owner finds the track and the moment on Instagram or TikTok using only the card.

## 8. Stage 0: spikes before product code

Put throwaway code in `spikes/` and results in `docs/spikes/video.md` and `docs/spikes/music.md`.

| Spike | Question | Stop and ask the owner if |
|---|---|---|
| Video decode | Speed of sparse and 2 fps sampling on HEVC HDR 4K in Chrome and Edge; memory on long clips | Analysing the real trip's video would take over 10 min |
| Render and encode | Decode → WebGL → H.264 MP4 at 1080×1920; HDR tone mapping; rotation | A 30 s reel takes over 60 s |
| Browser support | Chrome, Edge, Android Chrome, iOS Safari, Firefox | iPhone cannot export at all |
| Platform limits | Current rules for mixed carousels, reels and music in carousels | Music on mixed carousels is not available |
| Music rights | Read the primary terms of each source in 7.3; compare vendors for D | A planned source is not allowed |

A headless test browser has no HEVC, so automated tests need H.264 clips, and HEVC must be checked in real Chrome by the owner.

## 9. Out of scope

Accounts, backend, automatic posting to social networks, subtitles, text titles, voice detection, music generation,
a full timeline editor, mobile apps, and changes to the parked features (auto-enhance, AI captions).

## 10. Report after each stage

In Russian, at most one page: what works now, what the owner should check and how, measured numbers against the
targets, what did not work, open decisions. Run `pnpm lint && pnpm typecheck && pnpm test` and, for UI changes,
`pnpm e2e`; report the actual results, including failures.

## 11. First message to Codex

> Read `docs/codex/brief-video-reels-music.md` and the files from its section 2. Do stage 0 only. First show me
> the plan and your questions in Russian, and wait for my approval before writing code. Do not open `fixtures/private/`.
