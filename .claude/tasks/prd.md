# PRD — Trip Pack, Phase 0 (spikes) + MVP-1 (trip culling → carousels)

- **ID:** TP-MVP1
- **Date:** 2026-12-04
- **Source:** product discussion 2026-12-04 (pivot from "reels from a selection" to "Trip Pack")
- **Next:** MVP-2 = reels on top of the same analysis — draft spec `prd-reels-draft.md`. All phases: `docs/roadmap.md`.

## 1. Goal

After a trip people have hundreds–thousands of photos and videos and no energy to sort them. The user gives us the
**whole trip** (a folder or a big multi-select), and we return a **ready content pack**:

1. Junk and duplicates removed (bursts, near-identical shots, screenshots, documents, blurry/dark/accidental shots) — the best shot of each burst kept.
2. The trip split into **chapters** (days / places / events) with readable names ("Стамбул, 12 мая").
3. For each chapter a **ready carousel post**: 3–20 photos, cover first, story order, cropped to 4:5, one consistent color look.
   Plus a **summary carousel "Итоги поездки"**: the top shots of the whole trip, covering its chapters (3.7b).
4. Export: processed carousel JPEGs (ZIP) and, where the browser allows, **sorted best originals** into chapter folders.

All processing is **in the browser**: files never leave the device, no accounts, no server.
Videos in MVP-1 take part in chapters and in the "sorted originals" export; **reels from them come in MVP-2**.

### Phase 0 goal
Measure the risks before building: image decode throughput (JPEG/HEIC, embedded thumbnails), ML throughput and
quality (CLIP-class embeddings for duplicates/junk/aesthetics, faces), JPEG encode, ZIP / File System Access export,
video metadata (time/GPS) and poster frames. Record results and decisions (`docs/spikes/*.md`, `planning.md` §3).
**Test data:** a real trip set provided by the product owner (stays local, never committed).

### Out of scope for MVP-1 (→ `docs/roadmap.md`)
Reels and any video rendering, music, captions/hashtags (LLM), stories format, accounts/cloud, mobile apps,
saliency-based crop, editing of individual photos beyond crop mode and look.

## 2. Contracts

### 2.1 User input (`TripRequest`)
| Field | Type | Required | Default | Description |
|---|---|---|---|---|
| `files` | `File[]` | yes | — | From folder pick / drag&drop (recursive) / multi-select. 1..3000 media files |
| `dateRange` | `{ fromWallMs, toWallMs } \| null` | no | `null` (all) | Keep only items captured in the range (cuts off non-trip photos). Local wall-clock time of capture written as UTC ms (`Date.UTC(y, m, d, …)`), both ends inclusive (3.1.7) |
| `carouselSize` | int 3..20 | yes | 10 | Target photos per carousel |
| `look` | `"natural" \| "warm" \| "cinematic" \| "film"` | yes | `natural` | Color look for the whole trip |
| `seed` | uint32 | no | random | Tie-breaks |

### 2.2 Media item and features (`MediaItem`, `ItemFeatures`)
| Field | Type | Description |
|---|---|---|
| `id` | string | `${relativePath}:${size}:${lastModified}` |
| `kind` | `"photo" \| "video"` | |
| `fileName`, `relativePath` | string | `relativePath` from folder pick, else file name |
| `width`, `height` | number | After orientation/rotation |
| `capturedAt` | number (epoch ms, UTC) | See 3.1.6 |
| `capturedAtSource` | `"exif" \| "container" \| "fileModified"` | |
| `tzOffsetMin` | number \| null | From EXIF `OffsetTimeOriginal` when present |
| `gps` | `{ lat, lon } \| null` | |
| `device` | string \| null | EXIF Make+Model / container device |
| `durationSec` | number | Videos only |
| `features` | `ItemFeatures` | See below |

`ItemFeatures` (`analysisVersion: number` — bump invalidates cache):
`dHash: bigint (64)`, `hist: Float32Array(64)`, `embedding: Float32Array(D) | null` (L2-normalized),
`aesthetic: raw LAION V1 score (finite, ≈ 1..10) | null` (since `analysisVersion` 2, 3.15.1; core maps it to 0..1), `zeroShot: Record<JunkLabel | "travel", 0..1> | null`,
`subject: Record<SubjectLabel, 0..1> | null` (3.15.1), `sharpness: raw number`, `sharpnessTileMax: raw number | null` (3.15.1), `exposure: 0..1`, `colorfulness: 0..1`,
`faces: { count, boxes: Rect[], smile: 0..1, eyesOpen: 0..1 } | null` (null = not analyzed / model unavailable).

### 2.3 Trip plan (`TripPlan`) — central contract (core → UI → export; later → reels, mobile, backend)
| Field | Type | Description |
|---|---|---|
| `version` | `1` | Schema version |
| `seed`, `look`, `carouselSize` | | Echo of the request |
| `chapters` | `Chapter[]` | Chronological |
| `summary` | `{ title: string, carousel: Carousel, alternates: string[] } \| null` | "Итоги поездки" — the best of the whole trip (3.7b); `null` when the trip has < 2 chapters with carousels |
| `excluded` | `{ itemId, reason: ExcludeReason, duplicateOf?: itemId }[]` | Everything not used, with a reason (restorable) |
| `undated` | `itemId[]` | Items with `capturedAtSource = "fileModified"` (shown with a warning) |
| `suspects` | `{ itemId, reason: "document" }[]` | Kept photos that look like junk but are not excluded automatically (3.3.6): they stay in their chapter, are never carousel candidates, and the user confirms or clears them (3.11.6) |

`Chapter`: `{ id, title, place: { name: string | null, country: string | null } | null, dateFrom, dateTo, itemIds: string[] (kept photos, chronological), videoIds: string[] (kept videos; disjoint from itemIds, never in carousels), carousel: Carousel | null, alternates: string[] }`.
A country-only place (3.10) is `{ name: null, country }`; at least one of `name`/`country` is non-empty. Dates are epoch ms.
`Carousel`: `{ coverId, slides: Slide[], coverOptions: string[] }` (slides[0] is the cover; `coverOptions` ≤ 5 slide ids of the automatic order, 3.16.7; default `[]`, plan `version` stays 1).
`Slide`: `{ itemId, mode: "crop" | "fit", crop: Rect (normalized source coords; for "fit" — full frame), color: { wbGain: [r,g,b], exposureGain } }`.
`ExcludeReason`: `"exact_duplicate" | "near_duplicate" | "screenshot" | "document" | "blurry" | "dark" | "accidental" | "out_of_range" | "unsupported" | "decode_failed"`.

User edits are applied as **overrides** on top of the generated plan: `{ chapterId | "summary" → { slides order, replaced/removed/added items (added: MVP-1.6, 3.19), cover, mode per slide, title, excludedFromExport } }`, `{ restored itemIds }`, `{ clearedSuspects itemIds }` (→ regular kept photo), `{ confirmedSuspects itemIds }` (→ `excluded` with the suspect's reason). Regeneration keeps overrides when their items still exist.
Application (T18): `restored`/`clearedSuspects`/`confirmedSuspects` change which items are kept and are applied while building the plan. Restorable reasons: `near_duplicate`, `screenshot`, `blurry`, `dark`, `accidental`, `document` (undo of a confirmed suspect); ingest exclusions (`exact_duplicate`, `out_of_range`, `unsupported`, `decode_failed`) are not restorable. A restored item is a kept photo of its chapter that is not a carousel candidate on generation (it lands in the alternates; the user can replace it in). A restored near-duplicate still takes part in near-duplicate grouping (so groups stay stable) but is never marked `near_duplicate`; restored junk of other reasons is not compared. Chapter alternates include excluded near-duplicates (3.7.5): choosing one as a replacement writes both `restored: [id]` and `replaced[from] = id`, otherwise the replacement is ignored. Carousel edits are applied afterwards, per carousel in the order replaced → removed → slide order → cover → mode → title; a replacement must be a kept photo of that chapter (summary: of any chapter), not already a slide and not an uncleared suspect; a removal that would empty the carousel is ignored; replaced/removed items move to the front of the alternates; chapters without a carousel accept only the title; entries for chapters/items that no longer exist are ignored. `excludedFromExport` does not change the plan: the applier returns the skipped carousel keys (`skipCarousels`) for export.

### 2.4 Output
**MVP-1.8:** superseded by 3.22 — slide format 3.22.3 (4:5 / 3:4 / 1:1 / original), save layout `<TripName>/<NN title>/NN.jpg` 3.22.7.3,
sorted originals dropped 3.22.7.5, trip name default 3.22.7.4. The lines below are the MVP-1 history.
- Carousels: JPEG 4:5, sRGB, **all metadata stripped** (no GPS); MVP-1.4: 1080×1350 … 2160×2700 by source resolution, quality 0.95 (3.17.1; was 1080×1350 q 0.90).
  Path: `<TripName>/carousels/NN_<chapter-title>/NN.jpg` (01 = cover); the summary carousel goes to `<TripName>/carousels/00_Итоги поездки/`. Delivered as one ZIP (stored, no compression) or written to a user-picked directory.
- Sorted originals (directory export; MVP-1.4: also in the ZIP, split into parts, 3.17.2): unchanged original files of kept items (+ videos, toggle, default on)
  into `<TripName>/originals/NN_<chapter-title>/<fileName>`; name collisions get the suffix ` (2)`.
- `<TripName>` default: `Trip_<dateFrom>_<dateTo>` (YYYY-MM-DD); editable.

## 3. Business logic

### 3.1 Ingest
1. Sources: folder pick (`<input webkitdirectory>`), drag&drop of files/folders (recursive via `webkitGetAsEntry`), multi-select.
2. Accepted: photo `jpg, jpeg, heic, heif, png, webp`; video `mp4, mov, m4v`. Others are ignored silently (counted in the summary: "пропущено N файлов другого типа"). OS sidecar and hidden files (macOS AppleDouble `._*`, `.DS_Store`, `Thumbs.db`, `desktop.ini`, any dot-prefixed file name, and anything under a dot-prefixed folder such as Android `DCIM/.thumbnails/`, `.trashed-*`, `.pending-*`) are skipped even when their extension matches and are not counted.
3. Limits: ≤ 3000 media files (extra → `E_TOO_MANY_FILES`, the first 3000 by capture order are kept, user is told). The limit applies **last**, to the analysable items left after size, decode and `dateRange` exclusions and exact duplicates (so a whole-phone pick with a date range keeps the trip); dropped files and their exact copies are not shown. Photo ≤ 50 MiB, video ≤ 8 GiB (binary units) (larger → `E_FILE_TOO_LARGE`, excluded `unsupported`). No total limit (files are never loaded whole).
4. Exact duplicates are detected before analysis: same `size` and same SHA-256 of the first and last 64 KB → keep the one with the earliest `capturedAt` (tie: shortest path); others → `exact_duplicate`.
5. Metadata — photos via exifr (`DateTimeOriginal`, `OffsetTimeOriginal`, GPS, `Make`/`Model`, `Orientation`); videos via mediabunny (creation time — Apple `com.apple.quicktime.creationdate` preferred when plausible, it also gives `tzOffsetMin`; else `mvhd` — location atom if present, rotation, duration, codec).
6. `capturedAt`: EXIF `DateTimeOriginal` (+ `OffsetTimeOriginal` if present, else interpreted as local wall time) → container creation time → `File.lastModified` (marked `undated`).
7. `dateRange` given → items outside it → `out_of_range` (by local wall time of capture). `out_of_range` takes precedence over per-item errors (`E_FILE_TOO_LARGE`, `E_DECODE_FAILED`) when the capture date is known (EXIF/container, not `File.lastModified`).
8. No items left → `E_NO_VALID_MEDIA`.

### 3.2 Analysis — two tiers (workers; results cached, 3.9)
1. **Tier 1 (all photos + one poster frame per video):** a small image (≤ 256 px long side) — the embedded EXIF/HEIC thumbnail if it is ≥ 160 px, else a downscaled decode. Compute `dHash`, `hist`, `embedding`, `zeroShot`, `aesthetic`.
2. **Tier 2 (photos that survive 3.3 and 3.4, plus all near-duplicate group members):** decode at 512 px long side; compute `sharpness`, `exposure`, `colorfulness`, `faces`.
3. Video poster: frame at 10% of duration via WebCodecs (MVP-1.10: the key frame at or before 10 %, 3.25.2); codec unsupported → no poster, video still takes part in chapters by time/GPS (`embedding = null`). A poster that fails to decode after one retry is treated the same way (no poster, video kept, not excluded).
4. HEIC: native decode where `createImageBitmap` supports it, else libheif wasm in a worker. Decode failure → `decode_failed`, item excluded, run continues.
5. Photo HDR gain maps (iPhone HEIC / Ultra HDR JPEG) are ignored: the SDR base image is used.
6. Model failures: embedding model → `E_MODEL_LOAD_FAILED` warning, continue with `embedding/zeroShot/aesthetic = null` (dup detection by dHash only, no zero-shot junk, aesthetic weight 0). Face model → `faces = null`, face weight 0.

### 3.3 Junk detection (excluded with reason; restorable)
Evaluated in this order; first match wins:
1. `screenshot`: PNG without camera `Make`. No zero-shot term (T3 calibration 2026-12-06: the PNG rule caught 5 of 6 labelled screenshots with no false positive; `zeroShot.screenshot ≥ 0.60` had precision 0.29).
2. `document`: **not excluded** — see 6.
3. `accidental`: `exposure < 0.10` and `colorfulness < 0.05`. No zero-shot term (T3: `zeroShot.accidental ≥ 0.60` flagged 150 of 416 photos, 0 of 46 reviewed were junk).
4. `dark`: `exposure < 0.15`.
5. `blurry`: replaced by 3.15.2 (`sharpnessTileMax < 500` and `subjectSharpNorm < 0.05`) and no face with box area ≥ 5% of the frame. Face model unavailable (`faces = null`, 3.2.6) → no face exemption: soft portraits may be excluded (restorable).
6. Suspect `document` (owner decision 2026-12-06): `zeroShot.document ≥ 0.60` (documents, receipts, tickets, slides, whiteboards) on a photo that no rule 1–5 excluded → `TripPlan.suspects` with reason `document`.
   The photo stays kept but is not a carousel candidate (3.7, 3.7b); the user confirms or clears it (3.11.6). T3 precision was ≈ 0.4, too low for automatic exclusion.
`zeroShot` = softmax over the label prompt set (`packages/assets/ml/prompts.json`; labels: `travel`, `screenshot`, `document`, `accidental`) with logit scale 100. Text embeddings are precomputed offline and shipped as JSON.
All four labels stay in the softmax (the calibration used this set), even though only `document` is used by a rule.
`sharpnessNorm = min(1, sharpness / P95(sharpness over all photos of the trip))`.
Rule 1 and the suspect check 6 need only tier 1 and run before tier 2; rules 3–5 run after tier 2.
`dark` and `accidental` thresholds are not calibrated: the real set had 1 dark labelled photo (T3); re-check on a larger set. `blurry` was recalibrated in T26 (3.15.2; planning.md "T26 blur calibration"); `sharpnessNorm` (P95) is a debug/comparison term only since then.

### 3.4 Near-duplicates and bursts
Definition (owner decision 2026-12-04): a duplicate is a **repeat of the same shot** — bursts and re-shots with almost the same framing. Different shots of the same place/scene are NOT duplicates: they stay kept, and carousel selection (3.7) handles variety within a scene.
1. Candidates: photos sorted by `capturedAt`; pairs within 60 s of each other.
2. Pair is similar if `cosine(embedding) ≥ 0.93` **or** `hamming(dHash) ≤ 16` (if embeddings missing: dHash only).
3. Groups = connected components (union-find) of similar pairs.
4. Group winner = max `quality` (3.5); others → `near_duplicate` with `duplicateOf = winner`; they become the chapter's `alternates`. Undated photos (`capturedAtSource = "fileModified"`) are not compared: their file times are not capture times.
All thresholds are constants with PRD references. Calibrated in T3 (2026-12-06, 416 photos, owner labels, OpenAI CLIP B/32 int8): pair precision 0.80, recall 0.73
(previous 120 s / ≤ 8: 0.71 / 0.72); dHash-only degraded mode at the same values: 0.78 / 0.49. About 1 group in 5 is wrong; wrongly hidden shots are restorable from "Excluded".

### 3.5 Quality score (photos, 0..1)
`quality = Σ w·m / Σ w` over available metrics:
| Metric m | w | Notes |
|---|---|---|
| `subjectSharpNorm` | 0.25 | 3.15.2 (replaced `sharpnessNorm`, which stays a debug term) |
| `exposure` | 0.15 | `(1 − |meanLuma − 0.45| / 0.55) × (1 − clippedFraction)` |
| `colorfulness` | 0.10 | Hasler–Süsstrunk, `min(1, M/100)` |
| `aestheticNorm` | 0.20 | 3.15.4: percentile rank of the raw LAION score among the trip's photos (was 0.30 with `clamp((s − 3) / 4, 0, 1)`); skipped if null |
| `faceTerm` | 0.20 | only if `faces.count > 0`: `0.6 + 0.4·(0.5·smile + 0.5·eyesOpen)` (3.15.5; was `(0.5 + 0.5·smile) × eyesOpen`); skipped otherwise. Per face: `smile = mean(mouthSmileL/R)`, `eyesOpen = 1 − mean(eyeBlinkL/R)`; per photo: box-area-weighted mean over the ≤ 5 largest faces; faces found but none landmarked → `smile = 0, eyesOpen = 1` (term 0.8) |

### 3.6 Chapters
1. Input: kept photos + videos (not excluded), sorted by `capturedAt` (local wall time for day boundaries).
2. Boundary between consecutive items a→b if any: gap ≥ 4 h; local calendar day changes and gap ≥ 1 h; both geotagged and distance ≥ 30 km.
3. Merge: a chapter with < 6 kept photos merges into the time-closer neighbor **on the same local day**; if none, it stays.
   A neighbor is "on the same local day" when the last item of the earlier and the first item of the later chapter share a local calendar day; closeness = the gap between those two items; tie → the previous neighbor. Merging repeats (the chronologically first small chapter with an eligible neighbor first) until no small chapter can merge.
4. Place: reverse geocoding (offline, 3.10) of every geotagged item → most frequent city in the chapter (tie: earliest). Title: `"{city}, {d MMMM}"`; multi-day chapter: `"{city}, {d}–{d MMMM}"`; no GPS: `"День {n} · {d MMMM}"` where n = trip day index starting at 1.
   Clarifications: a city (name + country) beats country-only lookups; country-only lookups count only when no item of the chapter resolved to a city, and then the country name stands in for `{city}` (`"Турция, 12 мая"`). Multi-day over a month change: `"{city}, 30 апреля – 2 мая"` (spaced en dash; the year is never shown). Days come from local wall time (3.6.1); n = calendar days since the trip's first local day + 1 (empty days count), a multi-day chapter uses the n of its first day (`"День 2 · 2–3 мая"`). Month names are genitive from a fixed table (no `Intl`). Chapter id = `chapter:<id of its first item>`.
5. Chapters with < 3 kept photos get `carousel = null` (their items are still exported as originals and shown in the UI).
6. MVP-1.5: a chapter with > 40 kept photos is split into episodes (3.18.1) after step 3 and before step 4.

### 3.7 Carousel per chapter
0. Candidates = kept photos of the chapter except `suspects` (3.3.6) not cleared by the user.
1. `N = min(carouselSize, candidates)` (MVP-1.3: eligible above the quality floor, 3–10, see 3.16.5).
2. Cover = `argmax(0.35·aestheticNorm + 0.65·quality)` (3.15.4; without aesthetic: `quality`); tie → earliest. Multiplied by the subject `kindFactor` (3.15.3).
3. Rest: greedy MMR with λ = 0.6: `argmax(λ·quality − (1 − λ)·maxSim(c, selected))`, `sim = cosine(embedding)` (fallback `1 − hamming/64`), until N.
   The quality term is `quality · kindFactor`; food/utility caps and the people minimum per 3.15.3.
4. Order: cover first, then the rest chronologically (MVP-1.3: strong start and end, see 3.16.6).
5. Chapter `alternates` = all kept photos not in the carousel + its near-duplicates, sorted by quality desc.

### 3.7b Trip summary carousel ("Итоги поездки")
1. Built only if the trip has ≥ 2 chapters with a carousel; otherwise `summary = null`.
2. `N = carouselSize` (same setting as chapters; capped by the number of kept photos; MVP-1.3: see 3.16.5).
3. Candidates: all kept photos of the trip except uncleared `suspects` (the same photo may also appear in a chapter carousel — the summary is a "best of").
4. Cover = global argmax of the cover score of 3.7.2 (3.15.4 weights, kind-weighted per 3.15.3; tie → earliest).
5. Coverage pass: sort chapters by their best candidate's cover score desc; take each chapter's best candidate (by the cover score) while
   slides < N and the chapter is not yet represented. With more chapters than N − 1, the weakest chapters are skipped.
6. Fill pass: greedy MMR (λ = 0.6, `sim` as in 3.7.3) over the remaining candidates until N, with a per-chapter cap `ceil(N / chapterCount) + 1`.
   Kind factor, food/utility/interior caps (coverage and fill passes) and the people minimum per 3.15.3.
7. Order: cover first, then chronological (the trip as a story; MVP-1.3: see 3.16.6). Framing and color per 3.8, the same look.
8. Title: `"Итоги поездки · {place1}, {place2}…"` — the up to 3 most frequent places over the trip, in chronological order of first appearance.
   No places: `"Итоги поездки · {dateFrom}–{dateTo}"`.
   Places are counted like the chapter place (3.6.4), over every resolved item lookup of the trip: city lookups (name + country) beat country-only ones, which count only when no item of the trip resolved to a city (then the country name is shown); frequency ties → earlier first appearance. Dates use local wall time and the chapter-title date format (`"12–14 мая"`, `"30 апреля – 2 мая"`, no year).
9. Alternates of the summary = the top 30 kept photos of the trip by cover score that are not in it.

### 3.8 Framing and color (per slide)
1. Target 4:5 (MVP-1.8: the slide format of 3.22.3 replaces the fixed 4:5). Source aspect `a = w/h` (after orientation).
2. `a ≤ 0.8` (taller than 4:5): `crop` — full width, height cut, window centered on the faces' union center (or 0.4·h from top if no faces), clamped.
3. `0.8 < a < 1.5`: `crop` — full height, width cut, centered on the faces' union center (or image center), clamped. If the faces' union box (+10% margin) does not fit the window → `fit`.
4. `a ≥ 1.5` (wide/panorama): `fit` unless the faces' union box (+10% margin) fits into a centered crop window → then `crop` centered on faces.
5. `fit` = the whole image scaled to the output width, centered; background = the same image scaled to cover, Gaussian-blurred (σ = 40 px at 1080 width) and darkened by 30%. A source taller than the output (only via a user override to fit) is scaled to the output height instead, so fit never cuts.
6. (Superseded by 3.20 in MVP-1.7.) Color normalization: gray-world WB gains clamped to [0.92, 1.08]; exposure gain toward mean luma 0.45 clamped to [0.8, 1.25]; estimated from the tier-1 `hist` (4×4×4 RGB, bin centers) — no per-channel means exist in `ItemFeatures`; the narrow clamps bound the error (T18).
7. Look: `natural` — normalization only; `warm`, `cinematic`, `film` — 3D LUT (33³) at the preset intensity, applied after normalization. Same look for the whole trip.

### 3.9 Cache and resume
1. Features are stored in IndexedDB keyed by `item.id` + `analysisVersion`. Re-picking the same folder reuses them (only new/changed files are analyzed).
2. The current plan overrides (2.3) are stored per trip key (= hash of sorted item ids) and restored when the same set is picked again.
3. Quota exceeded → `E_STORAGE_QUOTA` warning, continue without caching.
4. Settings changes (`carouselSize`, `look`, `dateRange`, `seed`) rebuild the plan from cached features without re-analysis.

### 3.10 Offline reverse geocoding
Dataset built offline from GeoNames `cities15000` (CC-BY 4.0, attribution in the app's "About") with Russian alternate names when available; shipped as a compact grid-indexed file. Lookup: nearest city within 50 km; else country only = the country of the nearest city within 300 km (no polygons, so near borders it may name a neighbour); farther → `null`. Suburb/district feature codes (PPLX, PPLH, PPLQ, PPLW) are excluded so titles name the city. Names: Russian when available, else the GeoNames name. No network requests with coordinates.

### 3.11 Review UI behavior
**MVP-1.8:** the screen layout is superseded by 3.22.6 (day groups, carousel rows, «Изменить» editor, trip settings popover
3.22.6.5 with «Подобрать другие кадры» instead of «Пересобрать»), the Excluded screen by 3.22.9; the edit rules of 2, 3, 5, 6 stay.
1. The "Итоги поездки" card comes first (when present), then the chapters list with title, dates, counts (kept photos / videos / excluded), carousel preview (swipeable, rendered with the export path at preview size).
   The summary supports the same edits as a chapter carousel (2 below); it can be excluded from export.
2. Per carousel: reorder (drag), remove a slide, add a photo (MVP-1.6, 3.19), replace a slide from alternates, set cover, toggle `crop`/`fit`, rename the chapter, exclude the chapter from export.
3. "Excluded" bin grouped by reason; restore an item → it becomes a regular kept photo of its chapter (not auto-added to the carousel).
4. Global: look, carousel size, date range, "Пересобрать" (new seed, overrides kept).
5. Any photo thumbnail (slides, alternates, "Excluded" bin, chapter photos) opens a full-screen preview on tap/click: the original decoded to the screen size (not the tier-2 512 px), EXIF orientation applied, pinch/wheel zoom up to 100 % pixels, swipe/arrow keys to the neighbours of the same list, Esc/back or a click on the dimmed backdrop around the photo closes (the page stays visible behind it; a swipe, pan or a click on the photo or controls does not close); the preview is for looking only: the position and file name, arrows, zoom and «Закрыть», no list actions (owner 2026-12-17; they stay on the tiles, in the editor and in the pickers). The photo is fitted to the whole screen with the controls over it; a click on the photo hides or shows them (owner feedback 2026-12-17). Reason: blur, closed eyes and small text cannot be judged from thumbnails (owner feedback, T3 labelling).
6. Suspects (3.3.6): a "Возможно, документы" group (per chapter or one list) with "Это документ — исключить" (→ `confirmedSuspects`) and "Оставить" (→ `clearedSuspects`) per photo, plus "Исключить все". Until the user acts, suspects stay kept and out of carousels.

### 3.12 Export
**MVP-1.8:** superseded by 3.22.7 «Сохранить» (per-carousel save, save-all dialog, no originals, no «Экспорт» wording);
3 (progress/cancel), 4, 5 and 6 (directory safety) still hold.
1. Carousels: render each slide at 1080×1350 with the same renderer as preview (3.8), encode JPEG q 0.90, strip metadata; pack into a ZIP (store) streamed into a Blob, or write into a directory if the user chose "в папку" (`showDirectoryPicker`).
2. Sorted originals: only with `showDirectoryPicker`; copy the original `File` streams (no re-encode) — kept photos + videos (toggle) by chapter; excluded items are not copied.
3. Progress (items done / total), cancel → `E_CANCELLED` (partially written files stay, the user is told).
4. Errors: write/permission failure → `E_EXPORT_FAILED` with the reason.
5. **Source files are never modified, moved or deleted.** Input files are read-only (`File` objects from the picker).
   "Excluded" only marks an item in the plan; it does not touch the file.
6. Directory export writes **only inside a new `<TripName>` subfolder** of the chosen directory. If a folder with that name already exists,
   a suffix ` (2)`, ` (3)`… is added. Existing files are never overwritten, and nothing outside the subfolder is written or removed.
   This holds even when the user picks the trip's own source folder.

### 3.13 Resources
Worker pool = `min(4, hardwareConcurrency − 1)` (≥ 1; iOS: 1). Every `ImageBitmap`/`VideoFrame` closed after use. Never read whole videos; read photos one at a time per worker. On reset/cancel: terminate workers, revoke object URLs.

### 3.14 Selection-quality eval (MVP-1.1, debug only)
Background (2026-12-06): on two real trips the selection picked mostly food, signs and hotel rooms and no people. Before changing the ranking we
measure it against the owner's real Instagram posts (golden set, `fixtures/private/eval/<trip>/posted_matches.json`, built offline by
`tools/ml/match_posted.py`).
1. **Explain (core, pure):** `explainPlan(input: BuildPlanInput, plan)` (needs `preExcluded` for the same P95 set as `buildPlan`) → `DebugRow[]`, one per photo item, in item order:
   `{ itemId, relativePath, chapterId | null, role, excludeReason | null, duplicateOf | null, quality, cover, terms }` where
   `role` ∈ `summary_cover | summary_slide | chapter_cover | chapter_slide | alternate | kept | suspect | excluded | undated`
   (first match wins: excluded > summary_cover > summary_slide > chapter_cover > chapter_slide > suspect > undated > alternate > kept;
   excluded near-duplicates are listed among chapter alternates, hence excluded first; `*_cover` = slide 0), `quality`/`cover` are the exact values `buildPlan` used (prd 3.5, 3.7.2),
   and `terms` = `{ sharpnessNorm, exposure, colorfulness, aesthetic, face, zeroShot, faceCount, smile, eyesOpen }` (null when unavailable).
   Implemented by reusing the scoring code of `buildPlan` (no second copy of the formulas).
2. **Debug mode (web):** active only when the URL has `?debug=1`. Then the review screen shows a button «Отладочный отчёт (JSON)» that
   downloads `trip-pack-debug.json` = `{ version: 1, appAnalysisVersion, settings, stats, warnings: codes, rows: DebugRow[] }`, and
   `window.__tripPackDebug()` returns the same object (for Playwright). Without the flag nothing is exposed or rendered.
   The file is created locally by the user's own click (it contains file names; nothing is sent anywhere — privacy rule holds).
3. **Eval spec (opt-in):** `apps/web/e2e/eval.spec.ts`, skipped unless `EVAL_TRIP_DIR` and `EVAL_GOLDEN` are set. Opens `/?debug=1`, picks
   the folder, waits for review, reads `window.__tripPackDebug()`, and computes for the golden photos (matched by file name = basename of
   `relativePath`; a golden photo also counts as hit when its matched `runnerUp` is selected and the golden entry is flagged `ambiguous`,
   or when the selected item is its `duplicateOf` partner):
   - `summaryRecall` = golden photos among summary slides / golden count; `carouselRecall` = among any carousel slide;
   - `keptRecall` = golden photos not excluded; `excludedGolden` = list with reasons;
   - `goldenRank` = rank of each golden photo by `cover` among kept photos (1 = best), median and per photo;
   - `summarySlides` = the summary slides with `terms` (to see what beat the golden photos).
   Writes the result JSON to `EVAL_OUT` (default `test-results/eval.json`) and prints a short table. Records only; no assertions on scores.

### 3.15 Selection rework (MVP-1.2) — driven by the eval of 3.14
Baseline (trip A, docs/eval.md): summaryRecall 0/25, keptRecall 15/25; causes: relative `blurry` rule, saturated aesthetic, no subject
awareness, faces never rewarded. Offline probe on trip A CLIP embeddings (2026-12-07): the owner posts people, sea/sunsets **and** lit night
decor/signs; a person at a café table scores `food` on CLIP while the face detector sees the face. Hence: soft penalties, never hard bans by
CLIP subject; people = faces OR CLIP. Every step below is followed by the eval (3.14.3); numbers go to docs/eval.md.
**Target:** summaryRecall ≥ 5/25 **and** ≥ 5 of the 10 summary slides are photos posted by the owner or of the same kind (people / landscape) —
final judgement by the owner's eyes.

1. **Analysis v2 (`ANALYSIS_VERSION = 2`, cold re-analysis):**
   - `subject: SubjectScores | null` — `softmax(100 · cos(embedding, centroid))` over `SUBJECT_LABELS = people, landscape, city, food,
     interior, utility, nightlife, animal` (a second, independent softmax; prompt set in `tools/ml/prompts_src.json` → `subjects`, shipped in
     `prompts.json` as `subjectLabels` + `subjectEmbeddings`; prompts = the probe set of planning.md MVP-1.2). `null` when the embedding is null.
   - `aesthetic` now stores the **raw** LAION V1 score `s` (≈ 1..10), not the clamped 0..1 (zod: finite number). Core normalizes per trip.
   - `sharpnessTileMax: number | null` — tier 2: the 512 px luma split into a 4 × 4 grid, Laplacian variance per tile over the tile's pixels whose 4
     neighbours lie inside the image (tile edges use neighbouring-tile pixels); tiles of `floor(size/4)` px, the last row/column take the
     remainder; tiles with < 2 such pixels skipped; 0 when all are skipped; max over tiles. Null until tier 2.
   - Debug rows (3.14.1) `terms` add `subject`, `aestheticRaw`, `sharpnessTileMax`, `subjectKind` (step 3). The eval spec additionally
     writes the full debug report to `<EVAL_OUT without .json>.rows.json` (offline calibration).
2. **Blur (replaces 3.3.5 and the `sharpnessNorm` of 3.3/3.5):**
   - `subjectSharpNorm = min(1, sharpnessTileMax / P50(sharpnessTileMax over the trip photos))` (null-safe like 3.3; P50 ≤ 0 → 1). Used as the
     sharpness metric of `quality` (3.5) instead of `sharpnessNorm`: "as sharp as a typical photo of the trip" gets full credit. Debug `terms` keep `sharpnessNorm` (P95, comparison only) and add `subjectSharpNorm`.
   - `blurry` exclusion only when `sharpnessTileMax < BLUR_TILE_MAX_ABS` **and** `subjectSharpNorm < BLUR_TILE_MAX_REL` (no sharp region
     anywhere) and no large face (3.3.5 face exemption kept). Calibrated on the trip-A dump (planning.md "T26 blur calibration"): `BLUR_TILE_MAX_ABS = 500`, `BLUR_TILE_MAX_REL = 0.05`.
3. **Subject kind** (`subjectKind(features)` in core, pure): `people` when `faces.count > 0` with a face box ≥ 1 % of the frame **or**
   `subject.people ≥ 0.35`; else the argmax label of `subject`; `null` without `subject` and faces.
   - Cover/quality penalty factor `kindFactor`: `food` 0.75, `utility` 0.6, `interior` 0.8, everything else 1.0. Applied as
     `cover = coverScore · kindFactor`; MMR uses `quality · kindFactor`.
   - Summary quotas (3.7b): at most 1 `food`, at most 1 `utility`, at most 1 `interior`, at most 1 `animal` (owner decision 2026-12-07) slide (enforced in the coverage pass and the MMR fill;
     a chapter whose candidates are all over-quota uses its best anyway only when nothing else is left). Chapter carousels: at most
     `ceil(N / 4)` `food` slides and at most 1 `utility` slide.
   - If the trip has ≥ 3 `people` candidates, the summary contains at least `min(4, ⌈N/3⌉)` `people` slides (owner decision 2026-12-07; was `min(3, ⌊N/3⌋)`) (swap the lowest-scoring
     non-people, non-cover slides). Chapter carousel (N ≥ 3) with ≥ 2 people candidates: at least 2 people slides.
     The people minimum wins over the per-chapter cap of 3.7b.6 when that cap blocks every people candidate.
4. **Aesthetic (replaces the 3.5 mapping and the 3.7.2 weights):** `aestheticNorm = percentile rank of s among the trip's photos with s`
   (0..1, ties = mean rank; single photo → 0.5). Quality weight of aesthetic 0.30 → 0.20; cover = `0.35·aestheticNorm + 0.65·quality`.
5. **People bonus (replaces faceTerm in 3.5):** `faceTerm = 0.6 + 0.4·(0.5·smile + 0.5·eyesOpen)` when faces are present (≥ 0.6, so
   faces never lower quality below the skip case); weight 0.20 unchanged. (A `people` kindFactor of 1.15 was dropped after the offline probe: it filled the top 20 with people only and
   lowered the golden median rank 85 → 108; people presence in the summary is ensured by the 3.15.3 quota instead.)

Each step changes only its own constants/functions; earlier steps stay. If a step lowers summaryRecall or keptRecall versus the previous run,
stop and show the numbers to the owner before continuing.

### 3.16 Selection polish (MVP-1.3)
Owner review of the MVP-1.2 summary on trip A (2026-12-07): "much better, but needs to be better". Complaints: (1) slide order is not
thought through; (2) random strangers appear in picks; (3) two near-identical shots in one carousel; (4) aesthetics barely felt;
(5) the summary must hold the best, most aesthetic photos, not awkward ones; (6) a carousel must not be padded to 10 — up to 10, fewer
when there are not enough strong photos. Owner decisions: order = strong start and end; strangers are told apart by on-device face
recognition; carousel length 3–10.

1. **Eval v2 (scene recall, 3.14.3 extension).** A golden photo counts as *scene-found* when a slide is the golden photo, its near-duplicate
   partner (3.4), or a *scene sibling*: same chapter, `|Δt| ≤ 10 min`, `cosine(embedding) ≥ 0.90`. New metrics: `summarySceneRecall`,
   `carouselSceneRecall`; per carousel: slide count, `similarPairs` (slide pairs with `cosine ≥ SLIDE_MAX_SIMILARITY`, 3.16.2),
   `strangerSlides` (3.16.3). Exact metrics stay. `docs/eval.md` records both.
2. **No near-identical slides.** In chapter carousels and the summary a candidate is skipped when `cosine(embedding, any slide) ≥
   SLIDE_MAX_SIMILARITY` (fallback without embeddings: `hamming(dHash) ≤ 12`), whatever the capture-time gap (near-dup grouping 3.4 keeps its
   60 s window). Initial value 0.88; T31 calibrates it on trip A from a contact sheet of slide-candidate pairs in the 0.82–0.94 band and
   records the band → verdict table in planning. The skipped photo stays an alternate.
3. **Trip members vs strangers (on-device face recognition).**
   - Analysis v3 (`ANALYSIS_VERSION = 3`): for each of the ≤ 5 largest faces with box area ≥ 0.3 % of the frame, a 128-d L2-normalised
     identity embedding from SFace (OpenCV Zoo, Apache-2.0; ONNX, input 112×112 crop aligned by the 5 MediaPipe keypoints: eyes, nose tip,
     mouth corners). `Faces.identities: (number[] | null)[]`, aligned with `boxes` (null = face too small or not aligned). Stored only in the
     IndexedDB analysis cache like CLIP embeddings; never leaves the device; not exported. Model load failure → `E_MODEL_LOAD_FAILED`
     (warning, degraded): identities null, the 3.15.3 rules apply unchanged.
   - Core clustering over all identity embeddings of kept photos: single-link union of faces with `cosine ≥ FACE_SAME_PERSON_COSINE`
     (initial 0.45, calibrated in T32 on trip A). A cluster is a *trip member* when it appears in ≥ `max(3, ceil(0.03 · photosWithFaces))`
     distinct photos.
   - Per photo: `memberFace` = largest member face area (fraction of frame); `strangerFace` = largest non-member face area among faces with
     identities.
   - `people` kind (3.15.3) needs a member face ≥ 1 % of the frame or `subject.people ≥ 0.35` with no stranger face ≥ 1 %.
     A photo whose largest face is a stranger (≥ 1 %) and with no member face ≥ 1 % is kind `stranger`: excluded from carousel candidates
     (stays an alternate, not `excluded`). A photo with a member face and a stranger face ≥ 50 % of the largest member face area gets
     `kindFactor` 0.7.
   - Faceless people (owner decision 2026-12-07, after the trip A face sheet: strangers in picks are mostly shot from behind or far
     away, no face to recognise). In a trip with ≥ 1 member cluster, a photo with `subject.people ≥ 0.35` but no member face of any
     size and no unidentified face ≥ 1 % is not `people`: its kind is the argmax of the other subject labels and its `kindFactor`
     × 0.7. A member face < 1 % (full-body shot of a member) keeps the `people` kind via `subject.people`.
     The same applies when `subject.people < 0.35` but `people` is still the argmax label (owner decision 2026-12-07), so the rule has
     no step at 0.35.
   - An unidentified face (identity `null`) ≥ 1 % that is at least as large as the largest stranger face keeps the 3.15.3 rule for
     that photo (`people`), so an unaligned large face never makes the photo `stranger`.
   - No members → no strangers (owner decision 2026-12-07): in a trip without any member cluster (small selection, everyone in
     1–2 photos) no photo is `stranger`; a stranger face ≥ 1 % counts like an unidentified face (`people`, 3.15.3).
   - A `stranger` photo has `KIND_FACTOR` 0.5: it only orders alternates and debug covers (never a slide). In a chapter where no
     candidate is left (all `stranger`), the chapter still lists its alternates.
4. **Aesthetic v2 (replaces the 3.15.4 input, keeps the rank normalisation).** Analysis v3 adds `aestheticPrompt`: softmax(logit 100) of the
   CLIP image embedding over two prompt sets — good ("a stunning professional travel photograph", "a beautiful well-composed photo",
   "an award-winning landscape photo", "a flattering portrait photo") vs bad ("an awkward unflattering snapshot", "a boring cluttered photo",
   "a badly framed amateur photo", "an accidental photo"); value = summed probability of the good set, 0..1. Faces gain `jawOpen`
   (MediaPipe blendshape, area-weighted like `smile`). T34 runs an offline probe on the trip A rows dump and picks the aesthetic input among
   LAION rank, prompt rank and their mean, plus an *awkward-face* penalty (member face with `eyesOpen < 0.5`, or `jawOpen > 0.4` with
   `smile < 0.5` → `faceTerm × 0.5`; an open-mouth smile or laugh is not awkward, mid-word / chewing / yawning is), by the golden scene-aware median rank and the count of golden photos in the top 50. The choice and numbers go to
   planning; the formula here is updated by T34. Summary cover weights may move to `0.5·aestheticNorm + 0.5·quality` if the probe shows a gain.
   **T34 result (2026-12-07, owner decision):** `aestheticNorm` stays the LAION rank of 3.15.4; `aestheticPrompt` and `jawOpen` are
   debug terms only. The probe favoured the mean of LAION and prompt ranks (median rank 135 → 102), but on trip A the summary then lost
   people and the palm sunset (prompt score 0.09) and gained a shop interior and two cat photos (eval t34); at weight 0.25 the palm
   sunset was still replaced (t34b). The awkward-face penalty is not applied (inert on trip A, its only hit was a golden photo).
   Instead the owner added an `animal` summary cap and a larger summary people minimum (3.15.3).
5. **Variable length and a quality floor (replaces 3.7.1 and 3.7b.2).** `strength` = cover score (3.7.2, kind-weighted). Trip floors over all
   carousel candidates: `F_chapter` = P50 of strength, `F_summary` = P90 (T35 calibration on trip A: P70 kept only 56 % of the golden scenes above
   `F_chapter`, P50 keeps 80 %; percentile = nearest rank `sorted[min(n − 1, floor(p·n))]` over the trip's carousel candidates).
   - Chapter (MVP-1.5: per-chapter floor `min(F_chapter, P50 of the chapter)`, see 3.18.2): eligible = candidates with `strength ≥ F_chapter`; `N = min(carouselSize, eligible)`; `N < 3` → `carousel = null` (the photos
     remain in originals and in the chapter UI).
   - Summary: eligible = candidates with `strength ≥ F_summary`; `N = min(carouselSize, eligible)`; `N < 3` → take the top 3 by strength
     (a trip with ≥ 2 chapter carousels always has a summary). If the selection from the eligible set still yields < 3 slides
     (near-identical skip, caps), the next candidates by strength are added one at a time until 3 slides or no candidates are left;
     a summary with ≥ 3 slides is never widened. Chapters are never widened.
   - Coverage pass, quotas and the people minimum (3.7b.5, 3.15.3) work inside the eligible set only; a chapter without eligible photos is not
     covered. The people minimum never adds a photo below the floor.
   - `carouselSize` is the maximum; the UI label reads «до N фото».
6. **Order: strong start, strong second slide (replaces 3.7.4 and 3.7b.7).** Owner review of t36 (2026-12-08): a strong last slide is
   wasted — fewer viewers reach it, and Instagram reportedly re-shows an unswiped carousel from slide 2, so slide 2 is a second cover.
   `strength` = cover score (3.7.2, kind-weighted); group = `people` vs scene (any other kind or none). For N slides:
   1. slot 1 = the cover;
   2. slot 2 (N ≥ 2) = the strongest remaining slide whose group differs from the cover's; none → the strongest remaining. A slide
      with `similarity ≥ 0.80` (3.7.3 `sim`) to the cover is skipped while another is available;
   3. slots 3…N, greedy left to right: `argmax 0.5·strength + 0.3·contrast + 0.2·colorFlow`, where `contrast` = 1 when the slide's
      group differs from the previous slide, else 0; `colorFlow` = `1 − min(1, L1(hist_prev, hist) / 2)` over the 3.2.1 colour
      histograms (no histogram → 0.5). Two soft constraints filter the remaining slides, in this order of preference: (a) *run
      limit* — a slide of the same `kind` (3.15.3; `null` never matches) as each of the two previous slides is skipped; a slide is also
      skipped when, after placing it, some kind K among the remaining slides could no longer avoid a run of three:
      `ceil(count_K / 2) > others_K + 1` (`others_K` = remaining slides not of kind K, `null` kinds included; t36b showed the greedy
      deferring all weak food to the end, where nothing was left to separate it); (b) a slide
      with `similarity ≥ 0.80` to the previous slide is skipped. Candidates passing both are used; else those passing (a); else
      those passing (b); else all.
   Ties → earliest. No slot is reserved for the end: the weaker slides go last.
   User reordering (overrides) still wins.
7. **Cover options (owner decision 2026-12-08).** The cover is the most personal choice and the scores do not predict it (on trip A
   the owner's own post covers rank 135–255 of 530 by cover score). Each carousel (chapter and summary) carries `coverOptions` =
   the first 5 slide ids of the automatic order (3.16.6: the cover, then the strong, varied slots 2–5). The carousel editor
   (3.11.2) shows a row «Другие варианты обложки» above the slides: up to 4 thumbnails = `coverOptions` that are still slides and
   are not the current cover, in that order; one tap = «Сделать обложкой» (the same override as ★). Hidden when the row is empty.

Each step is measured with eval v2 on trip A; a drop of `summarySceneRecall` or `carouselSceneRecall` versus the previous run stops the work
and the numbers go to the owner. The stage ends with the owner reviewing the summary and two chapter carousels by eye.

### 3.17 Export quality (MVP-1.4)
Owner decision (2026-12-08): "always good quality" — slides usable beyond Instagram (print, other networks), and the unchanged
originals available in every browser, not only via "В папку" (Chrome/Edge).

1. **Full-quality slides (replaces the size and quality of 3.12.1).** Output width `W = clamp(round_to_multiple_of_4(w_src), 1080, 2160)` (ties up; keeps `H` integral),
   height `H = W · 5 / 4`, where `w_src` = the source pixels across the slide width: `crop` → crop width × oriented source width;
   `fit` → oriented source width. Below 1080 the slide is upscaled to 1080 (Instagram minimum); above 2160 it is downscaled.
   JPEG quality 0.95, sRGB, no metadata (unchanged). The `fit` background blur keeps σ = 40 px per 1080 px of width (3.8.5).
   Decode size follows the output size (no full-resolution decode beyond what `W×H` needs). Preview is unchanged (small size).
   The export summary shows «Слайдов JPEG (до 2160×2700): {n}». Performance target: 10 × 10 slides ≤ 180 s (was 60 s at 1080).
2. **Originals in the ZIP.** The «Оригиналы по папкам глав» toggle (+ «вместе с видео») is available for both targets, default on
   for both. Same content and paths as 3.12.2 (`<TripName>/originals/NN_<chapter-title>/<fileName>`, kept items, files copied
   byte for byte, excluded items not copied).
   - **Parts.** A ZIP part holds at most `ZIP_PART_MAX_BYTES` = 1 GiB of file data (engineering value: Safari keeps large Blobs in
     memory). Entries go in order: all carousel slides, then originals chapter by chapter in plan order. Before adding an original,
     if the part is non-empty and `partBytes + file.size > ZIP_PART_MAX_BYTES`, the part is closed and the next one starts with
     that file (a single file larger than the limit gets a part of its own). Carousels are never split from part 1.
   - Each part is a standalone ZIP with the same root folder `<TripName>/`, so unpacking all parts into one place gives one folder.
     Names: one part → `<TripName>.zip`; several → `<TripName> — часть {k}.zip`.
   - Parts are built **one at a time on demand**: part 1 starts on «Сохранить» and downloads automatically (as today); then the
     dialog shows «Часть {k} скачана. Подготовить часть {k+1}» — a click builds the next part, then «Скачать часть {k+1}»
     starts its download under a fresh click (building takes seconds, the first click's user activation would expire and browsers
     block or prompt for downloads without one). Only the built, not yet downloaded part is held. While parts remain, the dialog
     says that leaving the screen means saving the remaining parts again. The previous part's Blob is released once its download started. Before saving, the summary
     shows the total size of the originals and the estimated part count `≈ ceil((originalsBytes + slides · 3 MiB) / 1 GiB)`.
   - Progress counts files of the current part; cancel stops the current part (earlier parts stay downloaded) → `E_CANCELLED`.
   - Privacy text: «Всё сохраняется только на этом устройстве. В слайдах каруселей нет метаданных и геолокации; оригиналы
     копируются без изменений, со всеми их данными.» (originals keep their own EXIF/GPS — they are the user's files).

### 3.18 Dense chapters (MVP-1.5)
Owner complaint (2026-12-08): a dense day gives one chapter and so one carousel, however many photos it has; on a 6-day trip only
that day got a carousel. Diagnosis on trip B (Osaka, 329 photos, eval dump 2026-12-08): 7 chapters; the dense day had 141 kept
photos (median gap 1 min) and 83 of the trip's 184 candidates above `F_chapter`; the six other chapters had 0–2 photos above the
trip P50 (their own P50 0.32–0.51 vs `F_chapter` 0.569), so they lost their carousels (3.16.5), and with them the summary (3.7b.1).
Inside the dense day, time gaps ≥ 30 min and moves of 2–2.8 km between geotagged photos marked the same 4–5 places.

1. **Episodes (extends 3.6, after the merge of 3.6.3, before naming 3.6.4).** A chapter with more than `EPISODE_SPLIT_MIN_PHOTOS`
   = 40 kept photos (videos do not count, as in 3.6.3) is split into episodes:
   1. Boundary between consecutive items a→b of the chapter (photos and videos, capture order) if any: gap (`capturedAt`)
      ≥ `EPISODE_MAX_GAP_MS` = 30 min; or b is geotagged, the last geotagged item before b in the chapter (`g`) exists, the distance
      g→b (haversine) ≥ `EPISODE_MAX_JUMP_KM` = 1.5 km and the gap a→b ≥ `EPISODE_JUMP_MIN_GAP_MS` = 10 min (photos from a moving
      car or train do not split on every frame).
   2. Merge: an episode with < `EPISODE_MIN_PHOTOS` = 12 kept photos merges into its time-closer neighbour episode of the same
      chapter (closeness = gap between the last item of the earlier and the first item of the later episode; tie → previous).
      Repeat (the chronologically first small episode first) until no episode is small or one episode is left.
   2a. **Adaptive split (T44, after the T43 eval).** On trips A and C (Astana) days of continuous shooting stayed whole: no 30-min gap
      (videos fill the pauses between photos) and few geotagged photos (C: 52 of 415). After step 2, while an episode has more than
      `EPISODE_ADAPTIVE_MAX_PHOTOS` = 60 kept photos, it is cut at its largest gap between consecutive items (photos and videos) such
      that the gap ≥ `EPISODE_ADAPTIVE_MIN_GAP_MS` = 10 min and both sides keep ≥ `EPISODE_MIN_PHOTOS` = 12 kept photos (tie → the
      earliest gap); both parts are checked again. No such gap → the episode stays. Simulation: trip A 13 Aug 144 photos → 5 episodes
      (34 · 13 · 64 · 19 · 14), trip C 14 Sep 72 → 14 + 58, 15 Sep 87 → 39 + 48; trip B unchanged.
   3. One episode left → the chapter is not split. Otherwise each episode becomes a regular chapter of the plan: id, place, dates,
      `itemIds`/`videoIds`, carousel, alternates, summary coverage, export folders — everything per 3.6.4–3.17 on its own items.
      The place is the majority place of the episode itself (3.6.4).
   4. Title = the 3.6.4 title of the episode + `" · {part}"`, part from the local wall time of the episode's first item:
      `утро` 05:00–11:59, `день` 12:00–16:59, `вечер` 17:00–22:59, `ночь` 23:00–04:59. When several episodes of the same split
      chapter get the same part, each of them gets `"{part}, часть {k}"`, k = 1, 2… in time order among those episodes
      (`"Осака, 4 ноября · день, часть 1"`, `"… · день, часть 2"`, `"… · вечер"`). Chapters that were not split keep the 3.6.4 title.
   5. Deterministic; no ML features are used (a scene-change rule on embeddings is deferred: on trip B it added nothing to time and
      GPS). A dense day without gaps or moves (one place, continuous shooting) stays one chapter — known limit, manual split is
      roadmap Phase 4 (chapter editing: split / merge).
   6. Overrides keyed by a chapter id that no longer exists after the split are ignored (2.3, unchanged); the first episode keeps the
      old chapter id (`chapter:<first item id>`), so its edits survive.
2. **Chapter floor per chapter (replaces the chapter part of 3.16.5).** For each chapter eligible for a carousel (3.6.5):
   `F_chapter(c) = min(F_trip, P50(c))`, where `F_trip` = P50 of strength over all trip carousel candidates (unchanged) and `P50(c)` =
   P50 of strength over the carousel candidates of `c` (same nearest-rank percentile). Eligible = candidates with `strength ≥ F_chapter(c)`;
   `N = min(carouselSize, eligible)`; `N < 3` → `carousel = null` (as before). Effect: a chapter weaker than the trip average still gets
   its own better half (a chapter with ≥ 6 candidates always has ≥ 3 eligible); a strong chapter is still cut at the trip median.
   The summary floor `F_summary` = trip P90 is unchanged, as are the quotas, near-identical skip and order (3.16).
3. **Acceptance.** Eval (3.14) on trip A and trip B, plus the owner's one-day trip when provided:
   - trip B: the dense day becomes 3–4 chapters with carousels; every chapter with ≥ 6 candidates has a carousel; the summary exists;
   - trip A: `summarySceneRecall` and `carouselSceneRecall` do not drop versus T36c; the carousel count is recorded (9 → expected 11);
   - the owner reviews trip B's chapter list, titles and two episode carousels by eye (gate).

### 3.19 Adding photos to a carousel (MVP-1.6)
Owner request (2026-12-08): slides can be removed and replaced, but not added; the owner wants to add any photo of the trip.

1. **Contract.** `CarouselOverride.added?: itemId[]` (unique; an id may not also be in `removed` or be a `replaced` target — the
   schema rejects such overlaps). Plan and overrides `version` stay 1 (optional field; old overrides parse unchanged).
2. **Applier (extends 2.3).** Per carousel the order becomes replaced → removed → **added** → slide order → cover → mode → title.
   For each `added` id in list order: skipped when it is already a slide, is not a photo of `items`, is not a kept photo of the
   trip (any chapter, also for a chapter carousel) or is an uncleared suspect, or when the carousel already has
   `CAROUSEL_SIZE_MAX` = 20 slides; otherwise `buildSlide(photo)` (automatic framing 3.8) is appended and the id leaves the
   alternates. Chapters with `carousel = null` ignore `added` (unchanged: only the title applies).
   Plan schema (T45): a carousel has ≤ `CAROUSEL_SIZE_MAX` = 20 slides (was ≤ `carouselSize`; generated carousels still keep
   ≤ `carouselSize` by construction); a chapter slide must be a kept photo of **some** chapter (was: of its own chapter). A photo of another chapter
   stays in its own chapter (`itemIds`, originals folder); only the slide is shared, like the summary does.
3. **Candidates of the «Добавить фото» picker** (opened from the carousel editor; hidden when the carousel has 20 slides):
   - tab «Запасные» (default): the carousel's alternates (chapter: 3.7.5; summary: 3.7b.9), same order and badges as the
     replace drawer;
   - tab «Все фото поездки»: every photo of the trip that is not a slide of this carousel, grouped by chapter in plan order
     (chapter title as the group header), chronological inside a group; then a group «Исключённые» with photos excluded for a
     restorable reason (2.3: `near_duplicate`, `screenshot`, `blurry`, `dark`, `accidental`, `document`) with the reason as a
     badge. Uncleared suspects are listed in their chapter with the badge «Возможно, документ». Videos and non-restorable
     exclusions are not listed. Thumbnails load lazily, 60 per page with «Показать ещё» (as the replace drawer).
   - Tap on a thumbnail opens the full-screen preview (3.11.5) over that list; the button
     «Добавить» under each thumbnail adds directly. After adding, the picker stays open (several photos in a row) and the
     added photo disappears from both tabs; the counter «N из 20» is shown in the header; at 20 the picker closes.
4. **Override builders (web, pure).** Two primitives keep `added`/`removed` disjoint and correct whether or not an id is a
   generated slide (it may become one, or stop being one, after «Пересобрать»; the applier skips an `added` id that is already a
   slide and ignores a `removed` id that is not):
   - `show(id)`: drop it from `removed`, drop `replaced` entries whose target is it, append it to `added`;
   - `hide(id)`: drop its mode; if it is in `added` → drop it from `added` and append it to `removed`; else if it is a
     replacement (`replaced[origin] = id`) → delete that entry and append `origin` to `removed` unless `origin` is in `added`
     (then the origin is already shown as an added slide); else append it to `removed`.
   `addSlide(o, key, order, itemId, how)` = `show(itemId)`; `how = "restore"` (excluded, restorable) also appends to `restored`;
   `how = "clearSuspect"` also moves it to `clearedSuspects` (out of `confirmedSuspects`). It writes `slideOrder = [...order,
   itemId]`, `coverId = order[0]`; no-op when `order` has 20 ids or already contains the id.
   `removeSlide` = `hide`. `replaceSlide(from → to)`: `to` in `removed` → `show(to)` + `hide(from)`; `from` in `added` → drop `to`
   from `added`, rewrite `added[i] = to` in place, append `from` to `removed`; otherwise the replacement chain of 2.3 (unchanged).
   Removing or replacing an added photo keeps any `restored`/`clearedSuspects` entry it caused (same as reverting a replacement,
   3.11.2). Every builder result must pass `parsePlanOverrides`.
5. **Regeneration.** `added` entries survive «Пересобрать» and settings changes like other overrides; ids that no longer exist
   or are no longer kept (e.g. out of the new date range) are skipped. Export needs no change (it renders the applied plan).
6. Errors: none new (invalid entries are ignored by the applier; an invalid stored override fails `parsePlanOverrides` and is
   dropped as before).

### 3.20 Auto-enhance and one style per carousel (MVP-1.7)
**Status (2026-12-09): PARKED.** Implemented (T47–T50) but hidden by the web flag `FEATURES.autoEnhance = false` (slides use the
identity color). The T52 eval failed and the owner rejected one global rule; the redesign direction (scene-adaptive, face-based,
do-no-harm, accepted on owner labels) and the known spec bug (WB computed in sRGB, applied in linear) are in `tasks.md` Task 52.

Owner request (2026-12-08): photos need automatic light/shadows/contrast/white-balance correction so slides look finished and a
carousel looks like one set; the user must be able to apply and undo it. Today (3.8.6) only a narrow gray-world WB (±8 %) and an
exposure gain (0.8–1.25) from the 4×4×4 histogram are applied, always on. Owner decisions: on by default; on/off per trip,
carousel and photo; a strength slider; only carousel slides are enhanced (originals are copied unchanged, 2.4); manual
per-photo sliders (light, shadows, contrast, warmth) are deferred (roadmap Phase 4).

1. **Tone features (tier 2, 512 px; extends 2.2).** `ItemFeatures.tone: { lumaHist: Float32Array(64) (Rec.709 luma of sRGB values,
   normalized, sums to 1), midMean: [r, g, b] (mean sRGB of pixels with luma in [0.1, 0.9]; all pixels when none) } | null`.
   Optional field: `analysisVersion` stays 3; a cached photo without `tone` re-runs only tier 2 (as a cached photo without
   tier 2 does, 3.9.1). `null` = not analyzed (junk, video) → the slide gets the identity color (step 4).
2. **`SlideColor` v2 (replaces 3.8.6; plan `version` stays 1 — plans are not persisted).**
   `{ wbGain: [r, g, b], black, white, gamma, shadows, highlights, contrast, pivot, vibrance }`;
   identity = `wbGain [1,1,1], black 0, white 1, gamma 1, shadows 0, highlights 0, contrast 0, pivot 0.5, vibrance 0`.
   `exposureGain` is removed (gamma replaces it: no clipping).
3. **Per-photo estimate (core, pure, from `tone` + `colorfulness`).** Luma percentiles `P_q` from `lumaHist` with linear
   interpolation inside bins; `L(x)` below = the luma `x` mapped through the steps already estimated.
   1. White balance: `gray = mean(midMean)`, full gain `g_c = gray / midMean_c`; applied `1 + k·(g_c − 1)`, `k = 0.6`, or
      `k = 0.25` when `midMean_r / midMean_b > 1.4` (sunset, golden hour, warm interiors keep their mood); clamp [0.85, 1.15].
   2. Levels: `black = min(P0.5, 0.08)`, `white = max(P99.5, 0.85)` (fog, night and snow are not stretched to full range).
   3. Gamma: `M = (P50 − black) / (white − black)`; `gamma = clamp(ln 0.46 / ln M, 0.7, 1.4)` applied as `x^gamma`;
      night guard: `P50 < 0.12` → `gamma ≥ 0.85` and `shadows ≤ 0.25` (a night shot stays a night shot).
   4. Shadows: `shadows = clamp(0.6 · (0.15 − L(P10)) / 0.15, 0, 0.5)`.
   5. Highlights: `highlights = clamp(0.5 · (L(P97) − 0.90) / 0.10, 0, 0.5)`.
   6. Contrast: `std` = luma standard deviation of `lumaHist` after steps 2–3; `contrast = clamp(0.5 · (0.22 − std) / 0.22, 0, 0.35)`;
      `pivot` = `L(P50)`.
   7. Vibrance: `vibrance = clamp(0.8 · (0.30 − colorfulness), 0, 0.3)` (colorfulness 3.2.2, already 0..1).
4. **One style per carousel (harmonization; chapters and the summary, ≥ 2 slides).** For each slide predict after step 3:
   median luma `m_i = L(P50)`, temperature `t_i = ln(r/b)` of the white-balanced `midMean`, contrast `std_i`. Targets
   `m*`, `t*`, `std*` = medians over the carousel's slides. Each slide moves halfway (`α = 0.5`): gamma re-solved for
   `m_i + α(m* − m_i)` (same clamps); `wbGain_r ·= e^{α(t* − t_i)/2}`, `wbGain_b ·= e^{−α(t* − t_i)/2}` (clamp [0.85, 1.15]);
   `contrast += α · 0.5 · (std* − std_i) / 0.22` (clamp [0, 0.35]; a flatter-than-target slide gets more contrast);
   `pivot` follows the re-solved gamma (`L(P50)`); the night guard applies to the re-solved gamma; shadows, highlights and
   vibrance are not changed. Targets use every toned slide regardless of its on/off switch (switch and strength apply after).
   A photo in two carousels may get different params per slide. Photos without `tone` keep the identity and are not counted
   in the targets; `colorfulness = null` → vibrance 0. `L(x)` excludes white balance (T48).
5. **Strength and on/off (overrides, extends 2.3).** `PlanOverrides.enhance?: { enabled?: boolean (trip, default true),
   strength?: number (0..1, step 0.1, default 1), carousels?: Record<key, boolean>, items?: Record<itemId, boolean> }`
   (overrides `version` stays 1). Effective for a slide of carousel `key`: `items[id] ?? carousels[key] ?? enabled ?? true`.
   Off → identity (no correction at all, also no WB/exposure; the look 3.8.7 still applies). On → every parameter is
   interpolated toward identity by `strength` (gains/gamma `1 + s(v − 1)`, `white 1 − s(1 − v)`, `pivot` unchanged, the others
   `s·v`). Builders: switching the trip clears `carousels` and `items`; switching a carousel clears `items` of its slides.
   Applied in `applyOverrides` after the carousel edits (so added/replaced slides get colors too).
6. **Render (render-web, same shader for preview, viewer and export; extends 3.8).** Order per pixel: sRGB → linear, WB gains,
   → sRGB; levels `(x − black)/(white − black)`; gamma; local tone on luma `Y` with `B` = luma of the image blurred at 1/16
   resolution (σ = 2 % of the long side, bilinear up): `Y' = Y · 2^(1.5·shadows·(1 − smoothstep(0, 0.5, B)) − highlights·smoothstep(0.5, 1, B))`,
   color scaled by `Y'/max(Y, 1e-4)`; contrast `mix(x, S(x), contrast)` with `S` the logistic of slope 6 centered at `pivot`,
   normalized to map 0→0, 1→1; vibrance on chroma `c' = Y + (c − Y)(1 + vibrance·(1 − sat)·skin)`, `sat = max − min`,
   `skin = 0.3` for YCbCr `Cb ∈ [77, 127]`, `Cr ∈ [133, 173]`, else 1; clamp; then the look LUT (3.8.7). The fit background
   (3.8.5) uses the same color. Identity color → output equals today's natural path without normalization (golden test).
7. **UI.**
   - Review toolbar: switch «Автоулучшение» (on) and slider «Сила» 0–100 % (step 10).
   - Carousel card: switch «Улучшение» and a hold button «До/после» (shows the carousel with the identity color while held,
     also with Space while focused; not persisted).
   - Slide actions and the full-screen viewer of a slide: «Улучшение: вкл/выкл» for that photo and the same «До/после»; the
     viewer of slides shows the photo with its enhanced color (full frame, screen size, same renderer); other viewers
     (alternates, Excluded, chapter photos) show the plain original.
8. **Acceptance (eval, debug only).** A debug before/after contact sheet per carousel on trips A, B, C. Checks: share of
   clipped pixels (luma < 0.01 or > 0.99) after ≤ before + 1 pp per slide; per carousel the spread (max − min) of median luma
   and of temperature drops ≥ 30 % (identity vs on); export time +≤ 15 % (docs/perf.md). Measured in T49: GPU ≈ +2 %; software WebGL (SwiftShader, no GPU)
   +36 % for a fully enhanced slide — accepted as part of the existing no-GPU deviation (docs/perf.md), owner acknowledges at the gate. Owner eye-check gate; constants of
   steps 3–4 may be tuned at the gate and recorded here.
9. Errors: none new (render failures stay `E_EXPORT_FAILED` / renderer fallbacks as today).

### 3.21 Date range under «Дополнительно» (MVP-1.7)
Owner question (2026-12-08): the date range is noise for the common case (a trip folder). It stays (whole-gallery picks need it,
3.1.3/3.1.7) but moves into a collapsed «Дополнительно» section of the trip settings (pick screen and review settings),
collapsed by default and opened automatically when a range is set; a one-line hint «Нужно, если выбрали всю галерею телефона».
Auto-suggesting the trip range is deferred (roadmap).

### 3.22 Redesign: calm review, slide formats, save, captions (MVP-1.8)
Owner decisions 2026-12-08/09 on the design canvas (claude.ai artifact `a200e807-d11d-4cf1-85db-7657daf21aa3`, boards Main,
MainDark, Pick, Processing, Excluded, Export, Settings, Mobile; variants B/C are kept for comparison only). Goal: a calm,
intuitive product. The design boards are the visual source of truth; this section fixes behaviour and numbers.

1. **Visual system (variant A).** Inter (self-hosted, SIL OFL 1.1, licence recorded; no Google Fonts request — privacy, COEP),
   warm grays, no bright accent; primary button = text color on background (`#1c1c1a`/`#fff` light, `#ecebe8`/`#141413` dark).
   Tokens (CSS variables, Tailwind theme) copied from the boards: light `bg #fafaf9, text #1c1c1a, line #ebeae6, soft #62615d,
   muted #74736c (board #77766f darkened to pass AA 4.5:1, T56), sel #efeeea, btnBg #fff, btnLine #e2e1dc, dash #d4d3ce, panel #fff, note #f4f3f0`; dark `bg #141413,
   text #ecebe8, line #262624, soft #a9a7a1, muted #8f8d88, sel #242422, btnBg #1c1c1b, btnLine #2f2f2d, dash #3a3a37,
   panel #1c1c1b, note #242422`. Text/background pairs meet WCAG AA (4.5:1 body, 3:1 large/UI); touch targets ≥ 44 px on
   mobile. Radii 8/10/16 px as on the boards.
2. **Theme.** Light and dark; header toggle (sun/moon icon, label «Тёмная тема» / «Светлая тема»). Default follows
   `prefers-color-scheme` (CSS media query, so no flash before scripts run); a click stores `"light"|"dark"` in
   `localStorage["tripPack.theme"]` and sets `data-theme` on `<html>`, which overrides the media query. No server, no cookie.
3. **Slide format (replaces the fixed 4:5 of 3.8.1 / 2.4).** `TripSettings.format: "4:5" | "3:4" | "1:1" | "original"`
   (default `"4:5"`), echoed in `TripPlan.format` (plan `version` stays 1). Aspect `w/h`: 4:5 = 0.8, 3:4 = 0.75, 1:1 = 1.
   - Fixed formats: framing 3.8 unchanged with `SLIDE_ASPECT` replaced by the format aspect (tall/wide crop windows,
     wide → `fit` with blurred background per 3.8.4–3.8.5 using `WIDE_MIN_ASPECT` relative to the format:
     `a / aspect ≥ 1.5 / 0.8`, i.e. the same ratio of source to slide as today).
   - `"original"` («Без обрезки»): every slide is the full frame at the photo's own aspect: `mode = "crop"`,
     `crop = FULL_FRAME`; no blurred background; the per-slide `crop`/`fit` toggle is hidden; `modes` overrides are ignored.
     Hint under the selector: «Instagram покажет все слайды в пропорциях первого».
   - Export size (extends 3.17.1): `W = clamp(round4(w_src), 1080, 2160)`, `H = round(W / aspect)` with `aspect` = format
     aspect, or for `"original"` the oriented source aspect; for fixed formats `W` is rounded to a step that keeps
     `H` an integer (4:5 → 4, 3:4 → 12, 1:1 → 4; T57). If `max(W, H) > 4096` (very tall/wide originals), both are scaled down so the long side
     is 4096 (only `original` can reach it). Preview of `original`: long side capped at 900 px. Preview size = width 360 px with the same aspect.
   - The selector «Формат» (segmented 4:5 · 3:4 · 1:1 · Без обрезки) sits above the carousels of Review and is repeated in the
     save-all dialog; both edit the same setting. A change rebuilds the plan immediately (no «Применить»), overrides are kept,
     the value is persisted with the other settings. No 16:9; 9:16 comes with reels (MVP-2).
4. **Pick screen.** Header (product name, theme toggle). Title «Выберите фото и видео поездки», line «Файлы не покидают ваше
   устройство», buttons «Выбрать папку» (primary) and «Выбрать файлы», drop zone «Или перетащите сюда файлы и папки», footer
   «До 3000 фото и видео: jpg, heic, png, webp, mp4, mov» + «Дополнительно» (date range, 3.21). Carousel size and look move
   to the trip settings of Review (defaults 10 / natural on first run).
5. **Processing screen.** Title «Разбираем поездку», line «{N} файлов. Всё считается на этом устройстве — вкладку можно
   свернуть, но не закрывайте её.», progress bar with percent and ETA («Около {m} минут» / «Меньше минуты»; ETA shown after
   ≥ 5 % and ≥ 10 s, from the average rate of the current stage; hidden while unknown), stage list (existing stages), a
   partial-results strip «Уже нашли хорошие кадры · отсеяно {k}» with up to 9 thumbnails = covers of the draft plan's
   carousels (3.13 draft), updated at most every 2 s, and «Отменить».
6. **Review screen (replaces the chapter list of 3.11.1).**
   1. Header: product name; «Исключено · {n}» (opens Excluded); theme toggle; primary «Сохранить все» (7.2).
   2. Sidebar (desktop ≥ 1024 px, width 260): trip name (7.4) as title; stats «{files} файлов → {kept} лучших» and
      «{groups} глав · {carousels} каруселей»; button «Настройки поездки» (popover, 6.5); then the group list with the
      carousel count per group; the selected group is highlighted. First entry «Итоги поездки» when the summary exists.
   3. **Groups.** Chapters are grouped by the local calendar day of `dateFrom` (wall time, 3.6.1), in plan order. Group label
      line: `День {n} · {d MMMM}` (n per 3.6.4); group title: the distinct place names (city, else country) of its chapters in
      order, joined with « · », at most 2 then « и ещё {k}»; no place → `День {n}`. Chapters without a carousel are not
      shown as carousels; a group with none shows «Мало хороших кадров для карусели» and its photo count.
   4. Main area: the selected group's label + title, the «Формат» selector (3), then each carousel of the group:
      drag handle, publication number (6.6), short title (6.7) and «· {k} слайдов», buttons «Изменить» (opens the existing
      carousel editor: reorder, remove, replace, cover, crop/fit, rename, add — 3.11.2, 3.19, unchanged rules) and
      «Сохранить» (7.1); a strip of slide previews at the format aspect, height 130 px for 4:5 (others: same width 104 px);
      a dashed «+» tile = «Добавить фото» (3.19.3, hidden at 20 slides); the caption row (8). Click on a slide opens the
      viewer (3.11.5). On open (right after the analysis) the main area shows every group in order («Все подборки»,
      owner decision 2026-12-17); picking a group in the sidebar shows only that group.
   5. **Trip settings popover** («Настройки поездки»): «Фото в карусели» stepper «до {n}» 3–20 with the hint «Для всех
      каруселей поездки. У отдельной карусели фото можно добавить или убрать вручную.»; «Цвет» segmented (Естественный,
      Тёплый, Кино, Плёнка); «Дополнительно: даты поездки» collapsible (3.21); footer «Подобрать другие кадры» (new seed,
      overrides kept — the former «Пересобрать») and primary «Применить» (rebuild with the edited values; Esc/outside click
      discards edits). Focus is trapped while open.
   6. **Publication order.** `PlanOverrides.carouselOrder?: string[]` (carousel keys; optional, overrides `version` stays 1).
      Drag reorders carousels **only within their group** (dropping elsewhere is refused). Effective order: groups in plan
      order; inside a group, keys listed in `carouselOrder` first in that relative order, the rest after them in plan order;
      unknown keys are ignored. Publication numbers: summary = `00`; then 1, 2… over all shown carousels in effective order,
      skipping `excludedFromExport` ones, zero-padded to 2 digits (3 when > 99). The same numbers name the saved folders (7.3).
      Keyboard: the handle is a button; Alt+↑/↓ moves the carousel within its group.
   7. **Short title** of a carousel: the `title` override, else for an episode chapter (3.18.1.4) its part capitalised
      («Утро», «День, часть 1»), else the chapter's place name, else `День {n}`; the summary: «Итоги поездки». Core exposes
      the part as `Chapter.part?: string` (set by the episode split; plan `version` stays 1). Folders use the full title (7.3).
   8. «Не сохранять» (`excludedFromExport`) stays available inside «Изменить»; such a carousel is shown dimmed with
      «Не сохраняется» and has no number.
   9. **Mobile (< 1024 px):** header = trip name, theme toggle, «Сохранить все»; groups as horizontal chips (selected =
      filled); main = the selected group's carousels (title + «· {k}», «Изменить», save icon), horizontally scrollable
      strips 96 px wide; caption row with «Скопировать»; a bottom bar «Исключено · {n}». Works from 360 px width.
   10. Video items are not shown in Review (they return with reels, MVP-2); chapter counts show photos only.
7. **Save (replaces 3.12, 3.17.2 and the originals part of 2.4).** UI wording is «Сохранить», never «Экспорт» (also About).
   1. **Per carousel «Сохранить».** Renders the carousel's slides (3.17.1 sizes, current format). Target, by capability:
      - coarse pointer (`matchMedia("(pointer: coarse)")`) **and** `navigator.canShare({ files })` for the slide files →
        two steps: the button shows progress «Готовим {i}/{k}», then «Сохранить в Фото» — its click calls
        `navigator.share({ files })` (a fresh user activation; rendering takes longer than the activation window). The
        system sheet offers «Сохранить изображения». `AbortError` → `E_CANCELLED` (silent); other errors → `E_EXPORT_FAILED`.
        Files are `NN.jpg` (slide order). Prepared files are released when the user leaves the group or after sharing.
      - else `showDirectoryPicker` available → pick a folder → write `<NN title>/01.jpg…` inside it (3.12.6 rules: new
        subfolder, suffix ` (2)` on collision, never overwrite).
      - else → download `<NN title>.zip` (stored).
   2. **«Сохранить все»** opens the dialog: title «Сохранить все карусели»; line «{c} каруселей · {s} слайдов · ≈ {MB} МБ»
      (estimate `s × 1.5 MiB` for 4:5/3:4/1:1 at the source widths, shown rounded to 10 MB); «Название поездки» input (7.4);
      «Формат слайдов» (3); note «Внутри будет по папке на каждую карусель: «01 {title}», «02 …». Слайды пронумерованы в
      порядке публикации.»; «Отмена» and the primary action: «Выбрать папку и сохранить» when `showDirectoryPicker` exists
      (desktop Chromium), else «Скачать архив» (ZIP). On mobile the ZIP is the only option (no per-file share of all slides).
      Progress (slides done / total) and cancel stay as in 3.12.3; privacy line «Всё сохраняется только на этом устройстве.
      В слайдах нет метаданных и геолокации.»
   3. **Layout.** `<TripName>/<NN title>/<NN>.jpg`, NN = publication number (6.6), title = full chapter title or its
      override (summary «Итоги поездки» with `00`); slide numbers 01… in slide order (01 = cover). Excluded-from-save
      carousels are skipped. Name sanitising/length limits as today. No `carousels/` or `originals/` level.
   4. **Trip name** default: `{place}, {month}` where place = the most frequent country of chapters (else city, else
      «Поездка») and month = nominative month name of the trip's first day («май»); spanning two months «май–июнь»; more →
      «{first}–{last}»; year appended (` 2025`) only when it differs from the current year at the time the review opens (web
      only; core stays clock-free). Editable in the save-all dialog; persisted with the trip overrides.
   5. **Dropped:** sorted originals (directory and ZIP, the toggles «Оригиналы по папкам глав» / «вместе с видео»), the ZIP-vs-folder
      choice. Their code is removed. A ZIP of carousels only is ≈ 1.5 MiB × slides; when the
      estimate exceeds `ZIP_PART_MAX_BYTES` = 1 GiB the archive is still split into parts at carousel boundaries (never
      inside a carousel) with the existing on-demand flow — rare (> ~700 slides), kept for Safari memory.
8. **Captions (new).** One caption draft per carousel (chapters and summary), shown in an editable one-line field with
   «Другой вариант» (refresh icon) and «Скопировать» (clipboard; toast «Скопировано»). Never saved as a file.
   1. **Override:** `CarouselOverride.caption?: { text?: string (1..2200 chars, user-edited), variant?: number (int ≥ 0) }`.
      Displayed text = `text` if present, else `generateCaption(context, variant ?? 0)`. Editing writes `text` (debounced
      500 ms; clearing the field removes `text`); «Другой вариант» sets `variant + 1` and removes `text`.
   2. **Style rules (enforced by a test over the whole phrase bank and over generated captions):** 40–140 characters;
      exactly 1 or 2 emoji; at most one «!»; no «?» anywhere (no questions to followers); no «#» (no hashtags); none of the
      banned words/stems (case-insensitive): «незабываем», «волшебн», «атмосферн», «окунул», «невероятн», «потрясающ»,
      «райск», «сказочн», «лучшие моменты», «эмоци», «впечатлени», «делюсь», «подписыва», «лайк», «пишите в комментари»;
      no «мы» unless the carousel has a people slide (faces ≥ 1 on ≥ 2 slides).
   3. **Phrase bank** `packages/assets/captions/ru.json` (hand-written, reviewed by the owner): templates with slots
      `{place}` (place name, nominative — used only at the start of a sentence or before a comma/dash/period, never after a
      preposition, so no declension is needed), `{time}` («6 утра», «7 вечера», from the cover's local wall time: hour 5–11 →
      «{h} утра», 12–16 → «{h} дня», 17–22 → «{h} вечера», 23–4 → «{h} ночи», 12-hour form), `{dayPart}` («утро», «день»,
      «вечер», «ночь»), `{date}` («14 мая»), `{days}` (summary: trip length in days, with the correct plural form);
      each template has tags: `scene` (one of 8 below or `any`), `dayPart` (or `any`), `needs` (slots it uses), `kind`
      (`chapter` | `summary`), `people` (true → only when the people condition of 8.2 holds), optional `minDays` (summary only, ≥ 2: skipped when the trip
      is shorter). Target size ≥ 8 templates per
      scene and ≥ 12 `any` templates, ≥ 10 summary templates.
   4. **Scene** of a carousel: zero-shot over the slides' cached CLIP embeddings with the scene prompt set (`packages/assets/ml/scenes.json`
      `sceneLabels`, built offline from `tools/ml/scenes_src.json` by `tools/ml/build_prompts.py`; kept out of `prompts.json` so
      the analysis-cache identity does not change): `sea` (море, пляж), `mountains`, `oldtown` (старый
      город, архитектура, храмы), `street` (современный город, улицы), `nature` (лес, парк, озеро, поле), `food`, `night`,
      `snow`. Per slide `softmax(100 · e · Pᵀ)` averaged over slides; scene = argmax if its mean ≥ 0.35 and it is the
      argmax on ≥ 40 % of slides, else `any`. `night` additionally requires the cover's local hour in 19–5. Core gets
      the prompt matrix injected (no assets import).
   5. **Generation (core, pure, deterministic):** candidates = bank templates of the carousel's `kind` whose `needs` are
      all available (no place → no `{place}` templates) and whose `scene`/`dayPart`/`people` match (exact match or `any`);
      ranked: exact scene first, then exact dayPart; the variant `v` picks candidate `(hash(carouselKey + seed) + v) mod n`
      within the top tier, then continues into the next tiers when exhausted (a cycle over all candidates). Slots are
      filled with real data only (place 3.6.4, time/date of the cover, day count); a filled caption that breaks 8.2 is
      skipped. No candidate → fallback «📍 {place}, {date}» or «📷 {date}» (exempt from the 40-char minimum; other
      rules hold). Tiers: exact scene + exact dayPart, exact scene, exact dayPart, both `any`; hash = FNV-1a 32 of `key + seed` (T58).
   6. Offline only; no network, no LLM. The phrase bank text is an owner gate (sample captions on trips A, B, C).
   7. **Owner gate result (T59, 2026-12-10)** — supersedes the matching parts of 8.3 and 8.5:
      1. **No clock time in captions.** The `{time}` slot is removed from the bank, `slots.ts` and the docs; templates that
         used it are rewritten or dropped. `{dayPart}` stays only as a selection tag and as a word inside hand-written text.
      2. **No repeats within a trip.** `captionsForPlan(plan, …)` walks carousels in publication order (6.6, summary first)
         and gives each its variant-0 caption, skipping any template already chosen as the default of an earlier
         carousel of the same plan (next candidate in the cycle of 8.5); when every candidate is used, reuse is allowed.
         `variant v > 0` continues the same cycle from that default. Deterministic for a given plan + seed.
      3. **`food` scene needs stronger evidence:** argmax share ≥ 0.6 (other scenes keep 0.4); calibrated on the T59 dump.
      4. **Direction: generated, human-like text instead of a phrase bank.** The bank stays as the offline fallback; an AI
         caption source is chosen after the spike of 3.23 (owner reads both and decides).

### 3.22.13 Owner eye-check fixes: tile size, strip reorder, remove on the tile (MVP-1.8, owner 2026-12-10)
Owner findings: photos in the carousel strip are small and distorted; frames must be reorderable by drag right in the strip;
a frame must be removable from its thumbnail. Supersedes the tile sizes of 3.22.6.4 / 6.9.
1. **Distortion (bug).** `useLazyCanvas` transfers the bitmap into a `bitmaprenderer` canvas whose intrinsic size stays
   the default 300×150, so the slide is stretched to 2:1 and then cropped by `object-fit`. Before
   `transferFromImageBitmap(bitmap)` the canvas gets `width = bitmap.width`, `height = bitmap.height`. Every tile shows
   the slide at its own aspect, pixel-identical in proportions to the exported JPEG (no stretch, no extra crop).
2. **Tile size.** Strip tiles (and the dashed «Добавить фото» tile): **160 px** wide from 1024 px, **128 px** below.
   `original` tiles: height clamped to **120–214 px** at 160 px wide (same ratios as before). Preview render width stays
   360 px (≥ 2× of 160 px). The editor («Изменить») keeps its own size.
3. **Remove on the tile.** Each strip tile has a «×» button in its top-right corner (visible 24 px circle on a dark
   translucent backdrop; hit area ≥ 32 px; always visible on coarse pointers, on fine pointers shown on hover and on
   keyboard focus within the tile). Label «Убрать кадр {n} из карусели». Hidden when the carousel has 1 slide
   (`removeSlide` refuses). Click → `removeSlide` immediately (the photo becomes an alternate, as in the editor); a toast
   «Кадр убран» with the action button «Вернуть» stays **5 s**. **Owner 2026-12-10:** the toast shows a visible countdown (seconds left in a
   ring before the text + a shrinking bar at its bottom, not announced); hover does **not** pause it, keyboard focus inside
   it does (the countdown continues from where it stopped). The × glyph is literal white on `#000` 70 % with a light
   1 px ring in both themes (the dark theme's legacy `white` remap made it near-black). «Вернуть» restores that carousel's override entry exactly as
   it was before the removal (other carousels' edits made meanwhile are kept). A newer removal replaces the toast (only the
   last removal is undoable). Focus after removal: the next tile's open button (else the previous; else «Добавить фото»).
4. **Reorder by drag in the strip.** Pointer events, no DnD library (as 3.22.6.6):
   - mouse/pen: drag starts after the pointer moves ≥ 6 px with the button down on a tile (a click without movement still
     opens the viewer); touch: drag starts after a **400 ms** press without moving > 8 px (so a horizontal swipe still scrolls
     the strip); `navigator.vibrate?.(10)` on start where available.
   - While dragging: the tile follows the pointer horizontally (dimmed source), the other tiles shift to preview the drop
     slot; the strip auto-scrolls when the pointer is within 40 px of its left/right edge. Esc / pointercancel / lost
     capture → cancel (no change). Drop → `moveSlide(from, to)`; dropping at index 0 makes the photo the cover (2.3).
   - The «Добавить фото» tile and the × button are not drag sources or targets.
   - Keyboard: on a focused tile Alt+←/→ moves it by one; a polite live region announces «Кадр {n} из {k}» after a move;
     the open button keeps focus.
   - Not available while the row is in «Изменить» (the editor has its own controls) or while the carousel is being saved.
5. **Done when:** no stretched tiles at any format (browser test asserts canvas width/height = bitmap size); e2e: drag the 3rd
   tile to the 1st place → order changes and the new cover is shown; × then «Вернуть» → the strip is back as before; axe
   passes on Review with the × buttons in both themes.

### 3.23 Spike: AI captions, on-device vs cloud (MVP-1.8, owner decision 2026-12-10) — PARKED

**Parked 2026-12-10 (owner):** no AI text for now; MVP-1.8 ships phrase-bank captions with the 3.22.8.7 fixes. Resume later
from the partial spike in `git stash` (tasks.md T68).

Goal: owner compares captions written by a small on-device LLM and by a cloud LLM on the same carousels of trips A, B, C
and picks the source (or neither). Spike code only (`spikes/captions-ai/`, `tools/`); no app changes.
1. **Input = facts only, never pixels:** per carousel `{ kind, title (short title 6.7), place, date («14 мая»), dayPart,
   tripDays (summary), scene (8.4), people (8.2), subjects: top subject kinds with counts, slideCount }`, taken from the T59
   debug dump. No clock time, no coordinates, no file names.
2. **Prompt (Russian, one per carousel):** 1–2 short sentences, first person but «мы» only when `people`, plain spoken
   Russian, 1–2 emoji, no hashtags, no questions, no clichés (8.2 banned list given verbatim), mention only the given facts;
   3 variants per carousel; captions of one trip generated with the earlier ones in context so they do not repeat.
3. **On-device:** a WebGPU model through a permissive-licence runtime (transformers.js or WebLLM, Apache-2.0) and a model
   with a permissive licence (Apache-2.0/MIT; check the exact model card — e.g. Qwen2.5-1.5B-Instruct, Qwen3-1.7B/4B);
   record download size, cold load time, time per caption on this PC, and whether it runs on a phone-class GPU budget.
4. **Cloud:** Claude API (current Sonnet / Haiku model) from a Node script in `tools/captions-ai/`, owner's API key from the
   environment (`ANTHROPIC_API_KEY`, never committed); record cost per trip. Only the facts of 3.23.1 for the owner's own
   trips are sent. In the product this would be opt-in, off by default, with a consent dialog (decided after the spike).
5. **Output (private, `fixtures/private/eval/captions-ai/`):** a blind side-by-side table per carousel: bank v0 / on-device /
   cloud in shuffled columns (key in a separate file), style-rule check result (8.2) per caption, timings and cost summary.
   Owner gate: choose the source; then a follow-up task integrates it (download/consent UI, fallback to the bank).
9. **Excluded screen (restyle of 3.11.3).** Header with «← К поездке», theme toggle, «Сохранить все»; sidebar
   «Исключённые», «{n} фото не попали в подборку. Ваши файлы не удаляются.», reasons with counts (existing groups); main =
   reason title, hint «Возвращённое фото попадёт в свою главу, но не в карусель автоматически», grid of thumbnails with
   caption (reason detail) and «Вернуть» on hover/focus (always visible on touch). Rules of 3.11.3 / 3.11.6 unchanged.
10. **Removed code:** the Export screen (replaced by the dialog), originals export (`exportOriginals`, toggles, strings,
    summary sizes), `LookPicker` on Pick, the review toolbar, any «Экспорт» string. Auto-enhance stays parked: its controls
    are rendered only when `FEATURES.autoEnhance` is on, placed in the carousel editor (not on the main screen).
11. **Errors:** none new (`E_EXPORT_FAILED` for share/write failures, `E_CANCELLED` for a cancelled share/picker).
12. **Acceptance.** E2E (Playwright) on the fixture trip: theme toggle persists; format switch changes preview aspect and
    exported JPEG sizes (4:5 1080×1350 min, 1:1 1080×1080, original = source aspect); reorder within a group changes folder
    numbers; save-all ZIP layout per 7.3 with no `originals/`; caption copy puts text on the clipboard; axe check without
    serious violations on Pick, Processing, Review (both themes), Excluded, dialogs. Owner eye-check gate on desktop and phone.

### 3.24 Undo/redo, browser downloads, download progress (MVP-1.9, owner 2026-12-10)
Owner request: undo the last action (several steps); saves go through the browser's own downloads (so the browser's
downloads menu offers «Открыть» / «Показать в папке»); a visible «Скачивание» state with a progress bar. Owner decision:
a single carousel is downloaded as **one ZIP**.

1. **Edit history (undo/redo).**
   1. A history step = one committed change of the review state: `PlanOverrides` (any `setOverrides`: strip remove/move,
      editor edits, add photos, cover, crop/fit, rename, «Не сохранять», carousel reorder, caption edit / «Другой вариант»,
      Excluded «Вернуть») **or** a rebuild-only settings change (`format`, `look`, `carouselSize`, `seed` — Apply in the trip
      settings popover, «Подобрать другие кадры», the «Формат» selector). A step stores the full previous
      `{ overrides, settings }` snapshot (both are small immutable objects; no diffs).
   2. Not recorded: a change that only touches `tripName`; a no-op (`next === current`, or settings equal); a date-range change
      (re-ingest, 3.21) — it **clears** the history. The history is also cleared by a new trip run, `cancel`, `reset` and
      any new session. Session-only: never persisted, gone after a page reload.
   3. Depth: `HISTORY_LIMIT = 50` undo steps (oldest dropped). A new step clears the redo stack.
   4. `undo()`: pushes the current snapshot to redo, restores the previous one: overrides via the same path as
      `setOverrides` (applied + saved in the background, 3.9.2); when the settings differ, the plan is rebuilt with them
      (as `changeSettings`, overrides kept). `redo()` is symmetric. Undo/redo of a step never creates a new step.
      A restore that fails (`withOverrides`/rebuild throws) → the usual `fail` path; the history is cleared.
   5. Store exposes `canUndo`, `canRedo` (booleans in state) and `undo()`, `redo()`. Both are no-ops (and the controls
      disabled) while a save runs (`exporting`) or no session exists.
   6. **UI.** Review and Excluded headers: two icon buttons «Отменить» (↶) and «Повторить» (↷), labels as `aria-label` +
      `title` with the shortcut («Отменить (Ctrl+Z)», «Повторить (Ctrl+Shift+Z)»; ⌘ on macOS), disabled when not possible.
      On phones (< 1024 px) the same two buttons sit in the header next to «Сохранить все» (44 px targets).
      Keyboard (document level, Review and Excluded screens): Ctrl/⌘+Z = undo; Ctrl/⌘+Shift+Z and Ctrl+Y = redo;
      ignored when the focus is in an `input`, `textarea` or `contenteditable` (native text undo wins) and while a
      dialog/popover/drawer/viewer is open. After undo/redo a polite live region announces «Действие отменено» /
      «Действие повторено». Focus stays where it was (the restored element may not exist; no focus jump).
   7. **Strip toast (supersedes 3.22.13.3 «Вернуть» semantics).** The «Кадр убран» toast stays (5 s, countdown). Its
      «Вернуть» calls `undo()` when the removal is still the latest history step; otherwise (other edits after it) it falls
      back to `restoreCarousel` (recorded as a new step). Focus after «Вернуть» as in 3.22.13.3.
2. **Browser downloads as the default save (supersedes the target choice of 3.22.7.1–7.2).**
   1. Per carousel «Сохранить»: coarse pointer + Web Share with files → the two-step share of 3.22.7.1 (unchanged, phones);
      **otherwise always** a ZIP `<NN title>.zip` (stored, `<NN>.jpg` inside, slide order) handed to the browser download
      (`<a download>`, object URL). The folder picker is no longer used for a single carousel.
   2. The download starts automatically when the ZIP is built. Because the build outlasts the click's user activation,
      a browser may ask once to allow automatic downloads or block it silently; so after the download is started the row
      shows for **60 s** a link button «Скачать снова» (same blob; the object URL is revoked and the blob released after
      60 s, on the next save, on leaving the group, or on reset). Toast: «Архив «{name}» скачан — он в загрузках браузера».
   3. «Сохранить все»: the primary action is **«Скачать архив»** everywhere (ZIP, parts > 1 GiB as in 3.22.7.5).
      When `showDirectoryPicker` exists, a secondary (ghost) button «Сохранить в папку…» keeps the folder flow of
      3.22.7.2–7.3 unchanged. The dialog note says «В архиве будет по папке на каждую карусель…» for the ZIP wording.
   4. `saveTarget.ts`: `carouselSaveTarget` → `'share' | 'zip'`; save-all target is chosen by the clicked button.
3. **Download progress.**
   1. Per carousel while running: the row header shows «Скачивание… {i} из {k}» (slides rendered / total; before the
      first count «Скачивание…») and «Отменить»; under the header a 4 px progress bar across the row width
      (`role="progressbar"`, `aria-valuemin 0`, `aria-valuemax k`, `aria-valuenow i`, label «Ход скачивания»), color = text
      color on the `line` track, width transition ≤ 200 ms. ZIP finalising after the last slide shows the bar full and
      «Скачивание… {k} из {k}». Phones: the bar is shown the same way; the text is shortened to «{i}/{k}» next to the icon.
      The share path keeps the same bar with «Готовим {i} из {k}» (nothing is downloaded there).
   2. Save-all dialog (existing bar): text for the ZIP flow «Скачивание: {done} из {total}» («Часть {k} из {n}: скачивание
      {done} из {total}» for parts); the folder flow keeps «Сохранено {done} из {total}».
   3. While any save runs, the header «Сохранить все» button shows a small spinner and is disabled (exporting flag);
      progress numbers are not announced on every slide (only the start «Скачивание…» and the end toast are announced).
4. **Errors:** none new (`E_EXPORT_FAILED`, `E_CANCELLED` as before).
5. **Acceptance.** Unit: history push/limit/redo-clear/no-op/tripName-only/date-range clear; undo of a settings step
   rebuilds with the old format. Browser/e2e: remove a slide, change the format, Ctrl+Z twice → original strip and format;
   Ctrl+Shift+Z re-applies; Ctrl+Z inside the caption field does not trigger app undo; per-carousel «Сохранить» on desktop
   Chromium (with `showDirectoryPicker` present) produces a Playwright `download` named `<NN title>.zip` with the JPEGs, and
   the progress bar is visible while rendering; save-all «Скачать архив» downloads, «Сохранить в папку…» exists only with the
   API; axe passes on Review with the new controls in both themes.

### 3.25 Analysis speed: decoding off the main thread (MVP-1.10, owner 2026-12-17)
Owner request: deeper optimization of photo processing. Reference run (Astana trip, 416 photos / 148 HEVC videos, all HEIC
via WebCodecs): 125.9 s analysis. Bench 2026-12-17 on 30 HEIC + 12 MOV of that trip (Chromium, GPU): WebCodecs HEIC decode
alone 80–85 ms/file; with the main thread busy 50 of every 60 ms → 203 ms/file; with 12 CPU-busy workers → 114 ms/file;
a persistent decoder, WebGL tile drawing and libheif (1216 ms/file) are not faster. The whole decode layer runs on the
main thread today, so main-thread load (orchestration, demux, UI) slows the hardware decoder.
1. **Decode worker.** All analysis decoding — tier 1 / tier 2 photo images (JPEG/PNG/WebP via `createImageBitmap`, HEIC
   thumbnails + primaries via WebCodecs or libheif), and video posters (mediabunny + WebCodecs) — runs in **one** dedicated
   module worker (`decode.worker.ts`). Exactly one: the HEVC decoder limit (`MAX_HEVC_DECODERS`, adaptive `AnalysisConcurrency`)
   is per realm and the hardware engine is shared. libheif workers are spawned from it (nested workers).
   1. The main thread sends `File` objects (structured clone, no bytes copied) and item parameters; the worker returns
      `ImageBitmap`s **transferred** (never copied). Ownership rules of `AnalysisDecoder` are unchanged: the caller owns and
      closes every returned bitmap; a bitmap that arrives after cancellation is closed.
   2. Behaviour is identical to the in-thread decoder: same tiers, thumbnails, `keepTier2` / `decodePrimary` (one primary
      decode serves both tiers), orientation, HEIC path order (native → WebCodecs → libheif), poster retry and timeouts,
      the same `AppError` codes (`E_DECODE_FAILED`, `E_OUT_OF_MEMORY`, `E_CANCELLED`, `E_INTERNAL`).
   3. Stats shown in the performance report (`heicPaths`, `posterStats`, `hevcQueue`, `concurrency`) keep their shapes and
      are readable synchronously on the main thread: the worker attaches a stats snapshot to every reply and the client
      keeps the latest. `finished(video, remaining)` is forwarded to the worker.
   4. Cancellation: an aborted call rejects `E_CANCELLED` at once on the main thread and the worker is told to abort that
      call (its own `AbortSignal`), releasing decoders and bitmaps. `dispose()` (end of run, cancel, reset) terminates the
      worker and its libheif workers; pending calls reject `E_CANCELLED`.
   5. Fallback: when a module worker cannot be created (no `Worker`, creation throws, or the worker crashes during startup)
      the run uses the in-thread decoder (today's code) — no user-visible error. A crash after startup rejects the
      in-flight calls with `E_DECODE_FAILED` (per-file, run continues) and the next call starts a fresh worker.
2. **Video poster = key frame (supersedes the "frame at 10 %" of 3.2.3).** Poster = the **key frame at or before** 10 % of
   the duration (`EncodedPacketSink.getKeyPacket(t)`), so only one frame is decoded. No key packet found → the first frame
   (as today). Bench: median 105 → 70 ms, max 1183 → 132 ms; the key frame was ≤ 0.75 s before 10 % on the trip.
   `ANALYSIS_VERSION` is **not** bumped (an older poster in the cache is equally valid).
3. **Main-thread load in the performance report.** During analysis a `PerformanceObserver` for `longtask` (where
   supported) counts main-thread long tasks: count, total ms, max ms; the report shows a line «Главный поток · длинных
   задач N · сумма X с · максимум Y мс» (or «не измеряется» without support). The decoder-probe line is reworded: it is
   the interval between file completions, not decode time — «Интервал между файлами при пробе, мс · при 2 — … · при 1 — …».
4. **Errors:** none new.
5. **Acceptance.** Browser tests: the decode worker returns the same tier-1/tier-2 sizes and sources as the in-thread
   decoder for JPEG, PNG and HEIC fixtures and a poster for a video fixture; abort rejects `E_CANCELLED` and leaks no
   bitmap; dispose rejects pending calls; fallback path is used when worker creation throws. Poster test: the poster
   timestamp is the key frame ≤ 10 %. Perf: re-run on the Astana trip (`perf.spec`, `PERF_TRIP_DIR`) and record before/after
   in `docs/perf.md`; target: analysis ≥ 25 % faster than 125.9 s with no change in plan output beyond video posters.

### 3.26 Hostile files and hardening (MVP-1.11, owner 2026-12-17)
Owner request: protection from attacks, DDoS and malicious files posing as photos. Threat model and the
owner's dashboard steps: `docs/security.md`.
1. **Pixel limits.** Before any decode the declared size is checked: > `MAX_PHOTO_PIXELS` = 250 MP →
   `E_FILE_TOO_LARGE`, excluded `unsupported` (HEIF: the coded `ispe`, before `clap`; also the grid/tile sizes and the size
   libheif reports → `E_DECODE_FAILED`; a larger HEVC bitstream inside is contained by the libheif worker and its timeout). An EXIF thumbnail > 4 MP is ignored. Analysis decodes photos > 64 MP one at a
   time. JPEG size reading skips stuffed `FF 00` like decoders do. Music files ≤ 50 MiB.
2. **HEIF metadata** is located by our bounded parser; exifr gets only the TIFF payload (≤ 1 MiB), and of a JPEG/PNG only the first 1 MiB. exifr's own
   HEIF/AVIF parsers are unregistered: a zero-length box loops them forever.
3. **Time limits:** photo decode in analysis 60 s (native HEIC then falls back to libheif), video metadata 60 s → `E_DECODE_FAILED`; the run continues.
4. **Content decides the type:** no JPEG/PNG/WebP/HEIF signature → `E_DECODE_FAILED`, never decoded.
5. **Output names:** bidi control characters are replaced like other forbidden characters.
6. **Headers:** + `Permissions-Policy` (unused device features off), `Cross-Origin-Resource-Policy: same-origin`,
   HSTS one year. CI: `pnpm audit --prod --audit-level high`; pnpm `minimumReleaseAge` 3 days.

### 3.27 Accumulating pick (MVP-1.12, owner 2026-12-18)
Owner: files and folders of one trip may lie in different places and cannot be picked in one go.
1. Every folder pick, multi-select and drop **adds** to the selection instead of replacing it.
2. Under the drop zone: a list of sources, each with its file count and a remove button. A source is one picked or dropped
   folder; separately picked files share one source «Отдельные файлы». «Очистить выбор» empties the list.
3. A file already selected (same path, size, modification time) is not added twice; when a pick brings nothing new, the
   screen says «Эти файлы уже выбраны». The same folder picked again extends its source; a different folder with the same
   name is a new source. Copies under other paths are left to the exact-duplicate rule (3.1.4).
4. With a selection the buttons read «Добавить папку» / «Добавить файлы» and «Начать» is the only primary button.
5. More than 3000 photos/videos selected → a warning on the pick screen before the run (the limit itself: 3.1.3).
Out of scope: adding files to an already built trip from Review.

## 4. Error table

| Code | When | Severity | Message (RU UI) |
|---|---|---|---|
| `E_UNSUPPORTED_BROWSER` | No Workers / OffscreenCanvas / WebGL2 / IndexedDB / WebCrypto (`crypto.subtle`, 3.1.4) | blocking | «Браузер не поддерживается. Используйте актуальный Chrome или Edge» |
| `E_TOO_MANY_FILES` | > 3000 analysable media files (3.1.3; N = analysable items) | warning, extras dropped | «Взяли первые 3000 файлов из N» |
| `E_FILE_TOO_LARGE` | 3.1.3, 3.26.1 | item excluded | «Файл слишком большой» |
| `E_DECODE_FAILED` | Photo/poster decode failed (incl. a per-photo out-of-memory inside the isolated HEIC decoder worker) | item excluded | «Не удалось прочитать файл» |
| `E_NO_VALID_MEDIA` | Nothing left after ingest | blocking | «Нет подходящих фото и видео» |
| `E_MODEL_LOAD_FAILED` | Embedding or face model failed | warning, degraded | «ИИ-модель недоступна — отбор будет проще» |
| `E_STORAGE_QUOTA` | IndexedDB quota exceeded | warning | «Не хватает места для кэша — повторный анализ будет дольше» |
| `E_OUT_OF_MEMORY` | Allocation/decoder failure due to memory | blocking | «Не хватило памяти. Выберите меньше файлов или закройте вкладки» |
| `E_EXPORT_FAILED` | Write/encode/permission failure | blocking for export | «Не удалось сохранить: …» |
| `E_CANCELLED` | User cancel | info | — |
| `E_INTERNAL` | Invalid plan / unexpected | blocking | «Что-то пошло не так» + error id in the console |

## 5. Non-functional requirements

| Parameter | Target (mid-range laptop, Chrome desktop) — validated/adjusted in Phase 0 |
|---|---|
| Full analysis, 1000 photos (JPEG/HEIC mix) | ≤ 5 min, with live progress and partial results |
| Re-open the same trip (cache) | ≤ 20 s to the review screen |
| Plan rebuild after a settings change | ≤ 2 s |
| Export of 10 carousels × 10 slides | ≤ 60 s (MVP-1.4 full-quality slides: ≤ 180 s, 3.17.1) |
| Peak memory | ≤ 1.5 GB desktop; mobile web supported up to 500 files |
| Browsers | Chrome/Edge desktop: full. Safari/Firefox desktop: no "sorted originals" (no directory API) — decided in T2. Mobile Chrome/Safari: up to 500 files |
| Privacy | No file bytes, thumbnails, coordinates or metadata are sent anywhere; exported JPEGs have no metadata |
| Safety of user files | Originals are read-only for the app: never modified, moved, deleted or overwritten (3.12.5–3.12.6) |
| Licenses | MIT/Apache/BSD/ISC/MPL/LGPL-wasm only; models and datasets with licenses recorded (GeoNames CC-BY attribution shown) |
| Determinism | Same inputs + seed + overrides → identical plan |
| UI language | Russian (dictionary, i18n-ready) |
