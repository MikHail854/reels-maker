# Selection eval (prd 3.14)

How well does the automatic selection pick the photos a person would actually post? The eval
compares the plan of a real trip against a **golden set** = the photos the user posted to
Instagram from that trip. Everything here is local and private: the trip, the screenshots, the
golden set and the eval output live in `fixtures/private/` (git-ignored) and are never committed.
This document records **numbers only** — no file names, places or coordinates.

## Debug mode (prd 3.14.2)

Open the app with `?debug=1` (e.g. `http://localhost:5173/?debug=1`). Only then:

- the review screen shows «Отладочный отчёт (JSON)», which downloads `trip-pack-debug.json`
  = `{ version: 2, appAnalysisVersion, settings, stats, warnings, rows, carousels }`; `rows` = one
  `DebugRow` per photo (role, chapter, exclusion, `duplicateOf`, quality, cover, score terms —
  `explainPlan`, prd 3.14.1; since v2 also `capturedAt` (epoch ms) and `embedding` = the CLIP image
  embedding rounded to 4 decimals, `null` without one, prd 3.16.1); `carousels` = the summary
  (`key: "summary"`, `chapterId: null`) then every chapter carousel (`key` = `chapterId`), each
  with `itemIds` in slide order (slide 0 = cover; `explainCarousels`). No face identity vectors
  are dumped;
- `window.__tripPackDebug()` returns the same object (`null` before a trip is analysed).

Rows explain the effective plan shown on the review screen (carousel edits included). The file
holds file names; it is created only by the user's click and is not sent anywhere.

## 1. Build the golden set

Inputs (all under `fixtures/private/`):

- `<trip>` — the trip folder (originals, only read);
- `<posts dir>` — one subfolder per Instagram post with phone screenshots of its slides;
- `<out>` — output folder, e.g. `fixtures/private/eval/<trip-name>`.

```
node tools/ml/heic_thumbs.mjs "<trip>" "<out>/thumbs"
tools/ml/.venv/Scripts/python -I tools/ml/match_posted.py "<trip>" "<out>" --posted "<posts dir>"
```

- `heic_thumbs.mjs` decodes the HEIC originals (libheif-js) into small PPM thumbnails for the
  Python tool. libheif wasm runs out of memory after ~500 files: **re-run it while it reports
  failures** — already written thumbnails are skipped.
- `match_posted.py` matches each screenshot to an original (CLIP candidates re-ranked by NCC) and
  writes `<out>/posted_matches.json` plus one contact sheet per post. Check the sheets; slides
  flagged `ambiguous` (best and runner-up nearly equal, e.g. burst frames) count as hit when either
  is selected.

`posted_matches.json`: `{ trip, tripPhotos, posts: [{ name, slides: [{ screenshot, file, ncc,
clipCos, runnerUp, runnerUpNcc, flags }] }] }`; `file` / `runnerUp` = basename of the original.

## 2. Run the eval (prd 3.14.3)

From the repo root (the Playwright config builds the app and serves it with `vite preview`):

```
EVAL_TRIP_DIR="fixtures/private/trip/Кемер август 2026" EVAL_GOLDEN=fixtures/private/eval/kemer/posted_matches.json EVAL_OUT=fixtures/private/eval/kemer/baseline.json npx playwright test apps/web/e2e/eval.spec.ts
```

(PowerShell: set `$env:EVAL_TRIP_DIR = '...'` etc. first.) Without `EVAL_TRIP_DIR` and
`EVAL_GOLDEN` the spec is skipped. Analysis of ~1000 files takes several minutes (GPU enabled as
in `perf.spec.ts`; fresh browser context = cold analysis cache). `EVAL_OUT` defaults to
`test-results/eval.json`; keep real-trip output in `fixtures/private/`.

Golden photos are matched by file name (basename of `relativePath`); the golden count = all slides
of all posts, deduplicated by file. A golden photo counts as hit when it is selected, when its
`runnerUp` is selected and the entry is `ambiguous`, or when a `duplicateOf` partner (either
direction) is selected.

| Metric | Meaning |
|---|---|
| `summaryRecall` | golden photos among the summary («Итоги поездки») slides / golden count |
| `carouselRecall` | golden photos among any carousel slide (summary or chapter) / golden count |
| `keptRecall` | golden photos not excluded / golden count |
| `excludedGolden` | excluded golden photos with reason (and the duplicate partner) |
| `goldenRank` | rank of each golden photo by `cover` among kept photos (1 = best); `median` |
| `summarySlides` | summary slides with score `terms` (what beat the golden photos) |
| `roleCounts` | photos per role (`summary_cover`, `chapter_slide`, `excluded`, …) |
| `summarySceneRecall` | golden photos *scene-found* among the summary slides / golden count (prd 3.16.1) |
| `carouselSceneRecall` | golden photos *scene-found* among any carousel slide / golden count (prd 3.16.1) |
| `carousels` | per carousel (summary first, then chapters): `slideCount`, `similarPairs` = slide pairs with `cosine ≥ SLIDE_MAX_SIMILARITY` (0.88, prd 3.16.2) as `{ a, b, cosine }`, `strangerSlides` = slides whose `terms.subjectKind` is `stranger` (prd 3.16.3; always 0 until T33 adds the kind) |

`similarPairs` uses embedding cosine only (rows carry no dHash), so slides without embeddings are not
checked. Each row carries its CLIP embedding (4 decimals): the `.rows.json` dump is ~10 MB per 1000 photos.

**Scene recall (prd 3.16.1).** Exact recall misses a golden photo when the plan picked another
frame of the same scene (the owner shoots several near-identical frames and posts one). A golden
photo is *scene-found* when it is hit exactly (above) or a selected slide is its **scene
sibling**: same chapter as the golden photo, `|Δt| ≤ 10 min` and `cosine(embedding) ≥ 0.90`
(missing time/embedding or an excluded golden photo without a chapter → no sibling). Both exact
and scene metrics are recorded; `perPhoto` has `inSummaryScene` / `inCarouselScene` next to
`inSummary` / `inCarousel`. Cosines are computed from the 4-decimal embeddings of the rows
(error ≲ 1e-3), so the rows dump also serves offline calibration (similarity threshold, probes).

Also in the output: `missingGolden` (golden files not found in the trip), `perPhoto`, `settings`,
`warnings`. The spec records only; it asserts nothing about scores.

## Baseline

The eval also writes the full debug report next to `EVAL_OUT` as `<name>.rows.json` (offline calibration; keep it in `fixtures/private/`).


| Date | Commit | Trip (photos / videos) | Golden | summaryRecall | carouselRecall | keptRecall | Excluded golden | Median rank (of kept) | summarySceneRecall | carouselSceneRecall | Carousels with similar pairs |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 2026-12-07 | 80aee4e (+T24) | trip A: 832 / 172 | 25 (4 posts) | 0.00 (0/25) | 0.12 (3/25) | 0.60 (15/25) | 13 (blurry 9, near-dup 3, exact-dup 1) | 67 of 395 | — | — | — |
| 2026-12-07 | T25 (analysis v2) | trip A | 25 | 0.00 (0/25) | 0.12 (3/25) | 0.60 (15/25) | same as baseline | 67 of 395 | — | — | — |
| 2026-12-07 | T26 (blur by sharpest region) | trip A | 25 | 0.00 (0/25) | 0.04 (1/25) | 1.00 (25/25) | 9 (near-dup 8, exact-dup 1; partners kept) | 271.5 of 530 | — | — | — |
| 2026-12-07 | T27 (subject kind, quotas) | trip A | 25 | 0.00 (0/25) | 0.08 (2/25) | 1.00 (25/25) | same as T26 | 192.5 of 530 | — | — | — |
| 2026-12-07 | T28 (per-trip aesthetic) | trip A | 25 | 0.04 (1/25) | 0.12 (3/25) | 1.00 (25/25) | same as T26 | 221 of 530 | — | — | — |
| 2026-12-07 | T29 (people bonus) | trip A | 25 | 0.04 (1/25) | 0.16 (4/25) | 1.00 (25/25) | same as T26 | 161 of 530 | — | — | — |
| 2026-12-07 | T29 re-score (eval v2, T30) | trip A | 25 | 0.04 (1/25) | 0.16 (4/25) | 1.00 (25/25) | same as T26 | 161 of 530 | 0.04 (1/25) | 0.20 (5/25) | 5 of 11 (7 pairs) |
| 2026-12-07 | T31 (no near-identical slides) | trip A | 25 | 0.04 (1/25) | 0.16 (4/25) | 1.00 (25/25) | same as T26 | 161 of 530 | 0.04 (1/25) | 0.20 (5/25) | 0 of 11 |
| 2026-12-07 | T32 (analysis v3, cold; features not scored yet) | trip A | 25 | 0.04 (1/25) | 0.16 (4/25) | 1.00 (25/25) | same as T26 | 161 of 530 | 0.04 (1/25) | 0.20 (5/25) | 0 of 11 |
| 2026-12-07 | T33 (members and strangers, t33b) | trip A | 25 | 0.04 (1/25) | 0.16 (4/25) | 1.00 (25/25) | same as T26 | 164 of 530 | 0.04 (1/25) | 0.20 (5/25) | 0 of 11 (strangerSlides 0) |
| 2026-12-07 | T34 (aesthetic v2: mean of LAION and prompt ranks, t34) | trip A | 25 | 0.00 (0/25) | 0.16 (4/25) | 1.00 (25/25) | same as T26 | 139 of 530 | **0.00 (0/25)** | 0.20 (5/25) | 0 of 11 (strangerSlides 0) |
| 2026-12-07 | T34b (prompt rank weight 0.25 + animal cap + people min 4) | trip A | 25 | 0.00 (0/25) | 0.16 (4/25) | 1.00 (25/25) | same as T26 | 169 of 530 | 0.00 (0/25) | 0.20 (5/25) | 0 of 11 |
| 2026-12-07 | T34c (shipped: LAION rank only + animal cap + people min 4; summary identical to t33b) | trip A | 25 | 0.04 (1/25) | 0.16 (4/25) | 1.00 (25/25) | same as T26 | 164 of 530 | 0.04 (1/25) | 0.20 (5/25) | 0 of 11 |
| 2026-12-08 | T35 (quality floor: chapters P50, summary P90; 3–10 slides) | trip A | 25 | 0.04 (1/25) | 0.16 (4/25) | 1.00 (25/25) | same as T26 | 164 of 530 | 0.04 (1/25) | 0.20 (5/25) | 0 of 9 |
| 2026-12-08 | T36 (order: strong start and end) | trip A | 25 | 0.04 (1/25) | 0.16 (4/25) | 1.00 (25/25) | same as T26 | 164 of 530 | 0.04 (1/25) | 0.20 (5/25) | 0 of 9 |
| 2026-12-08 | T36c (order: strong second slide, kind run limit with lookahead) + T37 cover options | trip A | 25 | 0.04 (1/25) | 0.16 (4/25) | 1.00 (25/25) | same as T26 | 164 of 530 | 0.04 (1/25) | 0.20 (5/25) | 0 of 9 |
| 2026-12-08 | T41+T42 (episodes in dense chapters, per-chapter floor; t43) | trip A | 25 | 0.04 (1/25) | 0.36 (9/25) | 1.00 (25/25) | same as T26 | 164 of 530 | 0.08 (2/25) | 0.40 (10/25) | — (18 carousels) |
| 2026-12-08 | T44 (adaptive split of long episodes; t44) | trip A | 25 | 0.08 (2/25) | 0.40 (10/25) | 1.00 (25/25) | same as T26 | 164 of 530 | 0.12 (3/25) | 0.44 (11/25) | — (22 carousels) |

Baseline observations (trip A, GPU, Chromium; plan: 430 of 832 photos excluded, 395 kept; 102 chapter slides + 10 summary slides):
- The summary is 7 food photos + 3 landscapes, no people — reproduces the owner's complaint.
- Summary slides have `aesthetic` 0.95–1.0: the LAION mapping `clamp((s − 3) / 4)` saturates at s ≥ 7, so the 0.6 aesthetic weight of the cover
  score does not separate good photos, and food scores highest on LAION V1.
- Summary slides have no faces; the golden set is 13/25 photos of people.
- `blurry` (sharpnessNorm < 0.12 vs the trip P95) excluded 9 of 25 golden photos: sunsets, night and shallow-depth-of-field shots.
  The P95 reference is set by text/food close-ups.

After T26 (prd 3.15.2): `blurry` 204 → 8 photos, all golden kept; 530 photos kept. Ranking unchanged, so the summary is still 7 food + 2 landscape +
1 night shot and golden photos rank lower among the larger kept set — addressed by T27–T29.
After T27 (prd 3.15.3): summary = 4 people (owner against sea/mountains, couple selfies), 3 landscape (incl. canyon lake), 1 sunset,
1 food, 1 cat, 1 night decor — food 7 → 1, people 0 → 4. No exact golden photo yet: the owner's posts are near-identical shots of the same
scenes, and exact-file recall does not count a sibling frame.
After T28 (prd 3.15.4): first exact golden photo in the summary (1/25), carousels 3/25; median rank worse (192.5 → 221) — the rank
aesthetic flattens the score spread; summary = 3 people, 4 landscape, 1 food, 1 cat, 1 night decor.
After T29 (prd 3.15.5): summary = 5 people (cover is a people shot), 2 landscape, 1 food, 1 cat, 1 night decor; carousels 4/25;
median rank 221 → 161, 7 golden photos in the top 60. Exact summaryRecall stays 1/25 (target 5/25 not met by exact file) —
the owner reviews the summary by eye.
After T33 (prd 3.16.3, t33b): 284 detected faces, 85 clustered (199 without a cluster: excluded photo, < 0.3 % of the frame or unaligned), 4 clusters,
2 trip members (62 and 20 faces). Contact sheet per cluster: both member clusters pure (the owner; the companion) — accuracy gate
(purity ≥ 90 %) passed. strangerSlides 0 in all 11 carousels; scene recall unchanged; median rank 161 → 164. Summary = 5 people,
2 landscape, 1 food, 1 cat, 1 night decor.
After T35 (prd 3.16.5, t35): 9 carousels instead of 11 — the two smallest chapters (2 photos above `F_chapter` each) have no
carousel and keep their photos as alternates; slide counts 10, 7, 10×6, 7 (summary 10). Scene recall and median rank unchanged.
Floor calibration table: planning.md.
After T36 (prd 3.16.6, t36): slide sets and covers identical to t35 in all 9 carousels, only the order changed (cover first, the
strongest remaining slide last, people/scene alternating in the middle). Metrics unchanged by construction. Side effect seen on the
before/after sheet: the weakest slides (often food) gather in the slots just before the last one, because the middle is filled greedily
by strength.
After the owner review of t36: no strong last slot; slot 2 = strongest of the other people/scene group (t36b), plus a run limit
(no three slides of one kind in a row) with a lookahead (t36c) — t36b still ended one chapter with three food photos. t36c: same
slide sets and covers as t35 in all 9 carousels, longest same-kind run 2 everywhere (t36b: 3 in two chapters).

## Dense chapters (prd 3.18, MVP-1.5)

Trips without a golden set run the same spec with an empty golden file (`posts: []`); only chapters and carousels are read.
Trip B = 329 photos / 97 videos (6 days), trip C = 415 photos / 148 videos (5 days, 52 geotagged photos).

| Run | Trip | Chapters | Chapter carousels | Summary | Dense days (> 40 kept photos) |
|---|---|---|---|---|---|
| before (T36c code) | B | 7 | 1 | none | 1 day of 141 photos = 1 chapter; the 6 other chapters had 0–2 photos above the trip P50 |
| T41+T42 (t43) | B | 9 | 9 | 10 slides | that day → 61 · 54 · 26 |
| T41+T42 (t43) | C | 8 | 8 | 10 slides | 72 and 87 stayed whole (no 30-min gap: videos fill the pauses; few geotags); one day → 19 · 33 · 25 |
| T41+T42 (t43) | A | 18 | 18 | 10 slides | 144 stayed whole (124 photos + ~40 videos over 5 h without a 30-min gap) |
| T44 (t44) | B | 9 | 9 | 10 slides | unchanged |
| T44 (t44) | C | 10 | 10 | 10 slides | 72 → 14 · 58; 87 → 39 · 48 |
| T44 (t44) | A | 22 | 22 | 10 slides | 144 → 34 · 13 · 64 · 19 · 14 |

Trip A scene recall rose with the extra carousels (carousel 0.20 → 0.44, summary 0.04 → 0.12) — more carousels hold more photos, the
selection itself did not change. Every chapter with ≥ 6 candidates has a carousel on all three trips.


## Captions (prd 3.22.8)

The same eval run also dumps the generated post captions (owner gate on the phrase bank
`packages/assets/captions/ru.json`, prd 3.22.8.6). In debug mode `window.__tripPackCaptions()`
(async; loads the bank and the scene matrix `ml/scenes.json` on first call) returns one entry per
carousel of the effective plan, summary first: `key`, `kind`, `scene` (used for generation),
`sceneDetail` = `{ best, mean, argmaxShare, slides }` (the raw zero-shot winner before the
thresholds of prd 3.22.8.4 — shows why a carousel fell back to `any`), `place`, `people` (prd
3.22.8.2 condition) + `faceSlides`, `coverHour`, `tripDays`, `tierSizes` (valid candidates per tier,
prd 3.22.8.5) and `variants` 0–2 = `{ text, templateId (null = fallback), violations }`.

The spec writes next to `EVAL_OUT`: `<name>.captions.json` (the dump) and `<name>.captions.md`
(a table for the owner: carousel, scene, place, people, cover hour, v0/v1/v2 with template ids), and
adds `captions` to the result: carousels per scene, `people`, `withPlace`, `fallbackV0`,
`distinctTemplatesV0`, `styleViolations`. Place names are personal data: the dump stays in
`fixtures/private/`. Owner material from all trips: `fixtures/private/eval/captions-review.md`
(tables + template usage + bank coverage per scene/dayPart).

```
EVAL_TRIP_DIR="fixtures/private/trip/<trip>" EVAL_GOLDEN=fixtures/private/eval/<trip>/posted_matches.json EVAL_OUT=fixtures/private/eval/<trip>/t59.json npx playwright test apps/web/e2e/eval.spec.ts
```

Sample table format (texts from the bank; the real tables with places are private):

| Carousel | Scene (raw best, mean, share) | Place | People | Hour | v0 | v1 | v2 |
|---|---|---|---|---|---|---|---|
| chapter | sea (sea, 0.82, 1.0) | ‹place› | yes (2) | 6 | Утро у моря. Тихо, свежо, и весь день ещё впереди 🌊 [sea-09] | ‹place›, 6 утра. Море, песок и никаких планов на ближайший час 🐚 [sea-02] | Соль на коже, песок везде, море до самого горизонта 🌊 [sea-03] |

T59 run (2026-12-10, bank v1 = 110 templates, GPU, Chromium; A 2.6 min incl. build, B 1.3 min, C 1.4 min):

| Trip | Carousels | Scenes | People | Fallback (v0) | Style violations (v0–v2) | Distinct v0 templates | `{time}` read as a day count |
|---|---|---|---|---|---|---|---|
| A | 23 | food 9, sea 6, street 2, mountains 2, any 2, night 1, nature 1 | 12 | 0 | 0 | 14 of 23 | 2 |
| B | 10 | food 6, any 3, night 1 | 6 | 0 | 0 | 7 of 10 | 0 |
| C | 11 | street 5, any 5, food 1 | 7 | 0 | 0 | 7 of 11 | 3 |

Findings for the owner gate:
- **Repetition across carousels.** Tier 0 (exact scene + exact dayPart) holds one template per
  scene/dayPart pair (e.g. `food/evening` = `food-08` only), so every carousel with that pair gets
  the same v0: `food-08` 5× on trip A and 4× on trip B, `street-08` 4× on trip C. 53 of 110
  templates never appear in v0–v2 on the three trips.
- **`{time}` 12–16 h reads as a trip length**: «‹place›, 3 дня.» (3 pm) looks like «3 days»
  (`street-01`, `mountains-01`; 5 captions over A and C).
- **`food` is over-detected**: trip B summary (no food slide by subject kind) → `food` (mean
  0.45, share 0.5); chapters with 1 food slide of 5–10 → `food` (B). 16 of 44 carousels are `food`.
  `night` needs the cover hour in 19–5: a trip C chapter with `night` 0.64 / 0.7 and an 18 h cover
  → `any`.
- Odd phrases worth a look: `food-04` («Сначала фото, потом еда. Здесь это правило далось с
  трудом»), `street-05` («…даже ожидание зелёного света выглядит интересно»), `food-07` (dry
  description). Non-Russian geo names (e.g. a Latin district name on a transit day) pass into
  `{place}` as is.

### After the owner-gate fixes (T67, prd 3.22.8.7) — 2026-12-10

Same spec, `EVAL_OUT=fixtures/private/eval/<trip>/t67.json`. Defaults now come from `captionsForPlan`.

| Trip | Carousels | Distinct v0 templates (T59 → T67) | `food` carousels (T59 → T67) | `any` (T59 → T67) | Fallback v0 | Style violations |
|---|---|---|---|---|---|---|
| A (Kemer) | 23 | 14 → **23** | 9 → **5** | 2 → 6 | 0 | 0 |
| B (Osaka) | 10 | 7 → **10** | 6 → **3** | 3 → 6 | 0 | 0 |
| C (Astana) | 11 | 7 → **11** | 1 → 1 | 5 → 5 | 0 | 0 |

No repeated default within any trip; no `{time}` slot left. Carousels that lost `food` fall back to the
`any` templates (weak evidence), as intended by 3.22.8.7.3.
