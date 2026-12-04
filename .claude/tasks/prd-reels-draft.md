# PRD DRAFT — Reels engine (MVP-2)

> **Status: draft, not current.** Written 2026-12-04 as the original Phase 1 MVP (reels only). After the pivot to
> "Trip Pack" (see `prd.md`) the reels engine becomes **MVP-2** and reuses the MVP-1 analysis (features, faces,
> CLIP, chapters, IndexedDB cache). Revise this document (limits, ingest, analysis sections) before planning MVP-2:
> ingest/analysis here are superseded by `prd.md`; sections 2.3 (EDL), 3.5–3.13 (segmentation of video, selection,
> ordering, music, timeline, color, export, preview) remain the basis of MVP-2.

- **ID:** RM-MVP
- **Date:** 2026-12-04
- **Wiki/Jira:** — (source: discussion with product owner, 2026-12-04)
- **Roadmap for later phases:** `docs/roadmap.md`

## 1. Goal

A web app that automatically builds a vertical reel (9:16) from user-uploaded photos and videos:
it picks the best moments, orders them, picks music, cuts to the beat, applies effects and a
unified color grade, and exports an MP4. **All processing happens in the browser** (no server,
no accounts). Flow: "upload → get MP4".

### Phase 0 (spikes) — goal
Before writing the product, confirm or refute the 2 key risks and record measurements:
1. Decode (incl. iPhone HEVC/HDR) → WebGL → encode H.264/AAC → MP4 in the browser, at acceptable speed.
2. Speed of ML models in the browser (MediaPipe Face Landmarker; CLIP via ONNX Runtime Web — for Phase 2).

Phase 0 outcome: `docs/spikes/render.md`, `docs/spikes/ml.md` with numbers and a go/no-go per browser,
and fixed browser-support decisions (section 5).

### Out of scope for Phase 1 (→ `docs/roadmap.md`)
CLIP/aesthetics/semantic dedupe, mood-based music matching, recommending an official track with timing,
manual timeline editing, subtitles/text, keeping the clips' original audio, accounts, backend, mobile apps.

## 2. "API contract" — module interfaces

There is no REST in the MVP. The contracts are the TypeScript interfaces between modules. The central one is the **EDL**.

### 2.1 User input (`GenerateRequest`)
| Field | Type | Required | Description |
|---|---|---|---|
| `files` | `File[]` | yes | 1..50 files (see limits 3.1) |
| `targetDuration` | `15 \| 30 \| 60` | yes | Target length, sec. Default 30 |
| `style` | `"dynamic" \| "cinematic" \| "vlog" \| "calm"` | yes | Style preset. Default `dynamic` |
| `music` | `{ mode: "auto" } \| { mode: "library", trackId: string } \| { mode: "own", file: File }` | yes | Music source. Default `auto` |
| `seed` | `number` (uint32) | no | For "regenerate"; random if absent |

### 2.2 Analysis result (`MediaAnalysis`, per file)
| Field | Type | Description |
|---|---|---|
| `id` | string | Stable id: `${name}:${size}:${lastModified}` |
| `kind` | `"video" \| "photo"` | |
| `width`, `height` | number | After rotation is applied |
| `durationSec` | number | 0 for photos |
| `createdAt` | number (epoch ms) | See 3.1.5 |
| `isHdr` | boolean | transfer = PQ or HLG |
| `frames` | `FrameFeatures[]` | See 3.3 / 3.4 |
| `sceneCuts` | number[] | Scene-cut timestamps, sec |

`FrameFeatures`: `t, sharpness, exposure, colorfulness, motion, dHash (bigint 64), hist (Float32Array[64]), faces?: { count, maxArea, cx, cy, smile, eyesOpen }`.

### 2.3 EDL (`Edl`) — the timeline; contract between core ↔ preview ↔ export ↔ (later) mobile/backend
| Field | Type | Description |
|---|---|---|
| `version` | `1` | Schema version |
| `output` | `{ width: 1080, height: 1920, fps: 30 }` | |
| `durationSec` | number | Exact length = sum of shots |
| `seed` | number | |
| `style` | StyleId | |
| `lut` | `{ id: string, intensity: 0..1 }` | Style color grade |
| `music` | `{ source: "library" \| "own", trackId?, offsetSec, bpm, beatTimes: number[], fadeInSec, fadeOutSec }` | |
| `shots` | `Shot[]` | Ordered |

`Shot`: `{ mediaId, kind, srcStartSec, srcEndSec, startSec, durationSec, crop: CropKeyframe[], kenBurns?: { from: Rect, to: Rect }, color: { wbGain: [r,g,b], exposureGain, hdrToneMap: boolean }, transitionIn: { type: "cut" | "crossfade" | "zoom" | "slide", durationSec } }`.
`CropKeyframe`: `{ t, x, y, w, h }` in normalized source coordinates (0..1).

The EDL is validated by a zod schema; an invalid EDL → `E_INTERNAL`.

### 2.4 Output
MP4 file: H.264 High (`avc1.640028`), 1080×1920, 30 fps CFR, ~10 Mbps VBR; AAC-LC 48 kHz stereo 192 kbps.
Name: `reel_YYYYMMDD_HHmm.mp4`. Downloaded via `<a download>` (Blob URL).

## 3. Business logic

### 3.1 Upload and validation
1. Accepted formats: video `mp4, mov, m4v, webm`; photo `jpg, jpeg, png, webp, heic, heif`. Anything else → `E_UNSUPPORTED_FORMAT` (that file is skipped, the rest continue).
2. Limits: ≤ 50 files; video ≤ 10 min and ≤ 2 GB each; photo ≤ 50 MB; total ≤ 4 GB. Exceeding a limit → `E_TOO_MANY_FILES` / `E_FILE_TOO_LARGE` (file rejected before analysis).
3. Video: read the container metadata (mediabunny): codec, resolution, rotation, duration, color transfer. Check decodability with `VideoDecoder.isConfigSupported`. Not supported → `E_UNSUPPORTED_CODEC` (file skipped, shown in the UI with the reason).
4. HEIC/HEIF → decode to an ImageBitmap (libheif wasm) at load time.
5. `createdAt`: EXIF `DateTimeOriginal` → container `creation_time` → `File.lastModified`.
6. For each file: a thumbnail of ≤ 320 px on the long side (video: frame at 10% of duration).
7. If no valid files are left after 3.1.1–3.1.4 → `E_NO_VALID_MEDIA`.

### 3.2 Frame sampling (Web Worker)
1. Video: decode at analysis resolution (short side 256 px), take frames at 2 fps; ignore the first and last 0.3 s.
2. Photo: one frame (t=0) at the same resolution.
3. Each `VideoFrame` is closed (`close()`) immediately after metrics are computed. No more than 8 open frames at a time.

### 3.3 Classic metrics (per frame, in [0..1])
1. `sharpness`: variance of the Laplacian on luma, normalized as `min(1, var / P95)`, where P95 is the 95th percentile across all project frames.
2. `exposure`: `(1 − |meanLuma − 0.45| / 0.55) × (1 − clipped)`, where `clipped` is the fraction of pixels with luma < 0.02 or > 0.98.
3. `colorfulness`: Hasler–Süsstrunk metric, normalized `min(1, M / 100)`.
4. `motion`: mean |ΔY| between neighboring samples of the same video, normalized `min(1, d / 0.15)`; 0 for photos.
5. `dHash` (64 bits) and `hist`: a 64-bin RGB histogram (4×4×4), L1-normalized.

### 3.4 Faces (Web Worker, MediaPipe Face Landmarker, 1 fps; photos — 1 frame)
1. `count`; `maxArea` = area of the largest face / frame area; `cx, cy` = center of the largest face (0..1).
2. `smile` = mean(`mouthSmileLeft`, `mouthSmileRight`) blendshapes; `eyesOpen` = 1 − mean(`eyeBlinkLeft`, `eyeBlinkRight`).
3. Faces for the 2-fps samples in between are taken from the nearest 1-fps sample.
4. Model failed to load → `E_MODEL_LOAD_FAILED` (warning), continue without faces (`faces` = undefined, the face term = 0).

### 3.5 Segmentation into candidates
1. Scene cut: chi-square distance between `hist` of neighboring samples > `T_cut` = 0.5.
2. Within a scene, windows of length `L ∈ [style.minShot, style.maxShot]` with a 0.5 s step; window score = mean `frameScore` (3.6) of its frames.
3. NMS: inside a scene, take windows in descending score order, dropping those overlapping already-taken ones by > 0; ≤ 3 windows per scene.
4. Drop windows with mean `sharpness` < 0.2 or `exposure` < 0.2.
5. Photo = 1 candidate; its "length" = `style.photoShot` sec.
6. A candidate's `peakT` = time of the frame with the highest `frameScore` inside the window.

### 3.6 Frame scoring
`frameScore = wS·sharpness + wE·exposure + wC·colorfulness + wM·motion + wF·faceTerm − wShake·shake`, where
- `faceTerm = min(1, maxArea × 8) × (0.5 + 0.5·smile) × eyesOpen` (0 if there are no faces);
- `shake = motion × (1 − sharpness)`;
- weights come from the style preset (`packages/core/src/presets`). They sum to 1 (excluding `wShake`).

### 3.7 Selection
1. `avgShot` = mean shot length of the style (in beats → sec after the track is chosen, 3.9); `targetCount = ceil(targetDuration / avgShot)`.
2. If the total length of candidates < 50% of `targetDuration` → `E_NOT_ENOUGH_MATERIAL` (offer a shorter `targetDuration`; at 15 s — "add more files").
3. Greedy MMR with λ = 0.7: repeatedly add `argmax(λ·score − (1−λ)·maxSim(c, selected))`,
   `sim = 0.5·(1 − hamming(dHash)/64) + 0.5·histIntersection`.
4. Per-source cap: `max(2, ceil(targetCount / numSources) + 1)` shots.
5. Ties are broken with the seeded RNG (`seed`).

### 3.8 Order
1. Base: sort by `createdAt + srcStartSec`.
2. Hook (all styles except `calm`): the shot with the highest `score × (0.5 + 0.5·max(motion, faceTerm))` goes to position 0.
3. Ending: from the last 30% by time, pick the shot with min `motion` and max `score` and put it last.
4. `dynamic` style: the middle (positions 1..n−2) is rearranged into an energy arc — energy (`motion`) rises to a peak at ~70% of the length, then falls; ties keep chronological order.

### 3.9 Music
1. `library`: the track chosen by the user. `auto`: from library tracks with `styles ∋ style`, pick by `|track.energy − meanMotion(selection)|` → min; tie → seeded RNG.
2. Library tracks carry metadata (offline annotation): `bpm, beatTimes, downbeatTimes, energy, bestStartSec, styles, license, author, sourceUrl`.
3. `own`: decode (`decodeAudioData`); a track shorter than `targetDuration` → `E_TRACK_TOO_SHORT`; decode error → `E_AUDIO_DECODE_FAILED`. BPM and offset come from `web-audio-beat-detector`; beat grid `t_k = offset + k·60/bpm`; 4/4 metre. `bestStartSec` = start of the window of length `targetDuration` with the highest mean RMS (1 s step), snapped to the nearest beat.
4. `offsetSec` (where in the track the reel starts) = `bestStartSec`.

### 3.10 Building the timeline (EDL)
1. `barDur = 4·60/bpm`; final `durationSec = floor(targetDuration / barDur) · barDur` (whole bars).
2. Shot length in beats: `dynamic` 2, `vlog` 2–4 (by the candidate's length), `cinematic` 4, `calm` 4; at bpm > 140 the number of beats doubles. Shots are taken in order (3.8) until `durationSec` is filled; the last shot is trimmed to the boundary.
3. Video shot: a `durationSec` window centered on `peakT`, clamped to the candidate's and the source's bounds; if the source is shorter than the needed length, the shot gets fewer beats (minimum 1 beat).
4. Photo: Ken Burns `from` = the full 9:16 window → `to` = 1.12× zoom toward the face center (or the image center).
5. Crop to 9:16: for horizontal/square sources the window is centered on `cx` of the largest face, smoothed with a 1 s moving average and clamped to the frame bounds; with no faces — on the center. One keyframe per 0.5 s.
6. Transitions: on shots starting at a bar boundary — the style's transition (`dynamic`: zoom 0.2 s; `cinematic`: crossfade 0.5 s; `vlog`: slide 0.25 s; `calm`: crossfade 0.8 s); the rest are cuts. The first shot has no transition.
7. Audio: music only (the clips' original audio is muted in the MVP); fade-in 0.3 s, fade-out 1.5 s.

### 3.11 Color
1. HDR sources (PQ/HLG): tone mapping to SDR BT.709 (BT.2390 EETF in the shader) before the other steps.
2. Normalization: gray-world white balance gain per channel, clamped to [0.85, 1.15]; exposure gain toward mean luma 0.45, clamped to [0.7, 1.4]. Computed per shot from its analysis frames.
3. Style 3D LUT (33³, `.cube`) with `intensity` from the preset.

### 3.12 Export
1. The EDL is rendered offline frame by frame: for every output frame, decode the needed source frame(s) (seek to the keyframe ≤ `srcStartSec`), composite in WebGL, encode with `VideoEncoder`.
2. Audio: `OfflineAudioContext` 48 kHz → `AudioEncoder` AAC → mux (mediabunny) into MP4.
3. Progress = encoded frames / total frames; cancel → `E_CANCELLED`, all resources released.
4. Encoder error / unsupported config → `E_EXPORT_FAILED` (the message names the browser and the reason).

### 3.13 Preview
1. Plays the EDL in real time at 540×960 with the same compositor; the audio clock is the master; frames are dropped when lagging behind.
2. Scrubbing along the timeline.

### 3.14 Regenerate
1. Reuses the analysis already done (not recomputed), new `seed` → the RNG-dependent decisions change (track in `auto` mode, ties).
2. Changing `style`/`targetDuration`/`music` → rebuild from 3.5/3.7, analysis is not recomputed.

### 3.15 Resources
1. Pool size = `min(4, navigator.hardwareConcurrency − 1)`, ≥ 1.
2. On reset/cancel: `close()` every `VideoFrame`/`ImageBitmap`, terminate workers, revoke object URLs.
3. `E_OUT_OF_MEMORY`: caught when a decoder/allocation fails due to memory → suggest fewer files.

## 4. Error table

| Code | When | Severity | User-facing message (RU UI) |
|---|---|---|---|
| `E_UNSUPPORTED_BROWSER` | No WebCodecs/WebGL2 at startup | blocking | «Браузер не поддерживается. Используйте актуальный Chrome или Edge» |
| `E_UNSUPPORTED_FORMAT` | Extension/MIME not in 3.1.1 | file skipped | «Формат файла не поддерживается» |
| `E_FILE_TOO_LARGE` | Limits 3.1.2 per file / total | file rejected | «Файл слишком большой (макс. …)» |
| `E_TOO_MANY_FILES` | > 50 files | the extras are rejected | «Можно загрузить до 50 файлов» |
| `E_UNSUPPORTED_CODEC` | `isConfigSupported` = false | file skipped | «Этот браузер не умеет декодировать видео (кодек …)» |
| `E_DECODE_FAILED` | Error while decoding a file | file skipped | «Не удалось прочитать файл» |
| `E_NO_VALID_MEDIA` | No valid files left | blocking | «Нет подходящих файлов для монтажа» |
| `E_NOT_ENOUGH_MATERIAL` | 3.7.2 | blocking + suggestion | «Мало материала для N с. Сделать ролик короче?» |
| `E_MODEL_LOAD_FAILED` | Face model failed to load | warning | «Распознавание лиц недоступно, монтаж будет проще» |
| `E_AUDIO_DECODE_FAILED` | User's track failed to decode | blocking for this music mode | «Не удалось прочитать аудиофайл» |
| `E_TRACK_TOO_SHORT` | Track < targetDuration | blocking for this music mode | «Трек короче ролика» |
| `E_OUT_OF_MEMORY` | 3.15.3 | blocking | «Не хватило памяти. Уменьшите количество файлов» |
| `E_EXPORT_FAILED` | 3.12.4 | blocking | «Не удалось сохранить видео: …» |
| `E_CANCELLED` | User cancelled | info | — |
| `E_INTERNAL` | Invalid EDL / unexpected error | blocking | «Что-то пошло не так» + error id in the console |

## 5. Non-functional requirements

| Parameter | Target (checked on a mid-range laptop, Chrome) |
|---|---|
| Analysis of 20 files (≈5 min of video total) | ≤ 60 s |
| Building the EDL after analysis | ≤ 1 s |
| Export of a 30 s reel 1080×1920 | ≤ 60 s |
| Preview | ≥ 24 fps at 540×960 |
| Browsers (full support) | Chrome/Edge desktop + Android, latest 2 versions |
| Safari 17+/iOS, Firefox | Decided from Phase 0 results (support / partial / "unsupported" screen) |
| Privacy | No user files are sent over the network; only static assets/models are loaded |
| Licenses | Only MIT/Apache/BSD/ISC/MPL/LGPL (dynamic linking) libraries; AGPL/GPL forbidden in the bundle. Music: CC0 / royalty-free with commercial use, license recorded per track |
| Determinism | Same inputs + `seed` → identical EDL |
| UI language | Russian (strings in a dictionary, ready for i18n) |
