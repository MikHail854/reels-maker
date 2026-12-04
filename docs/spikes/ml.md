# Spike T3: ML quality and speed

Status: the tooling is ready, the model and license research is done, and a synthetic headless speed baseline is measured.
The first real-set calibration (2026-12-04, see "Real-set calibration") is **invalid for every ML threshold**: all three embedding sets in that export were degenerate.
It also showed that the duplicate labels describe scenes, not near-identical shots. Thresholds stay at the PRD values; a re-run is needed.
Preliminary model choice: **OpenAI CLIP ViT-B/32**, with **one** precision variant for both backends (fp16 is preferred, see below). Final choice at the gate.

## Purpose

This spike answers the planning §3 questions for T3:

1. Which embedding model to use, given speed, quality and license (prd 3.2.1, 3.3–3.5)?
2. What to do about the aesthetic head (prd 3.5)?
3. Face Landmarker or Face Detector (prd 3.2.2, 3.5)?
4. Which near-duplicate thresholds to use (prd 3.4: window 120 s, cosine ≥ 0.93, dHash ≤ 8)?
5. Which junk zero-shot threshold to use (prd 3.3: 0.60)? Plus precision and recall per rule.

Code: `spikes/ml/` (page, throwaway) and `tools/ml/` (offline Python). Nothing imports them.

## How to run

```
# one-time, offline tooling (Python 3.10)
py -3.10 -m venv tools/ml/.venv
tools/ml/.venv/Scripts/python -m pip install -r tools/ml/requirements.txt
tools/ml/.venv/Scripts/python -I tools/ml/download_models.py --vision quantized,fp16   # ~1.7 GB into spikes/ml/public/models (git-ignored)
tools/ml/.venv/Scripts/python -I tools/ml/build_prompts.py      # → spikes/ml/public/prompts/<model>.json (committed, ~200–300 KB)
tools/ml/.venv/Scripts/python -I tools/ml/reference_check.py --variant quantized   # Python reference (int8 graphs)
tools/ml/.venv/Scripts/python -I tools/ml/reference_check.py --variant fp16        # Python reference (fp16 graphs)

# page
npx -y pnpm@10.34.9 --filter @trip-pack/spike-ml dev     # http://localhost:5173 (COOP/COEP on)
# headless synthetic baseline (needs `npx -y pnpm@10.34.9 exec playwright install chromium` once)
npx -y pnpm@10.34.9 --filter @trip-pack/spike-ml bench -- --n 40 --eps wasm,webgpu --threads 1,4 --variants quantized,fp16
# headless "Analyze" on a real folder (no labelling) → aggregates JSON (counts, timings; no names)
cd spikes/ml && node scripts/analyze-real.ts --folder ../../fixtures/private/trip --ep wasm   --out ../../fixtures/private/results/ml-analyze-chromium-wasm.json [--variants clip-b32-openai:quantized,clip-b32-openai:fp16] [--channel msedge] [--headed]
```

The commands work the same in PowerShell 5.1 and Git Bash (no `cd … &&`). `scripts/bench.ts` runs as TypeScript through Node's
built-in type stripping, so it needs **Node ≥ 22.18** (the repo requires ≥ 22.12; the measurements used 24.16).
`bench` starts its own Vite server on 127.0.0.1:5179 with `--bypass-lock`, because Vite 8 otherwise refuses a second dev server
for the same project while the owner has `dev` open.

- `download_models.py` pins each Hugging Face revision **and the sha256 of every upstream file** (`registry.EXPECTED_SHA256`).
  The hashes were cross-checked against Hugging Face's own LFS sha256 values on 2026-12-04.
  A file is verified after download and on every cache hit; on a mismatch it is deleted and the run fails.
  Only HTTPS is accepted, including redirects. Downloads resume over HTTP Range.
  It records the source URL, revision, sha256, size and license in `spikes/ml/models.json`, which is committed and holds metadata only.
- `tools/ml/out/cache/` (git-ignored, about 1.4 GB) holds the combined LAION graphs and the aesthetic `.pth`.
  It is safe to delete. It is needed again only to rebuild the LAION split.
- `bench.ts` writes `spikes/ml/results/bench-<ts>.json`. That folder is git-ignored.
- Privacy: the page loads models, ORT wasm and MediaPipe wasm only from our own origin (Vite middleware `/ort/`, `/mediapipe/`, `/models/`).
  Picked photos stay in the tab and in IndexedDB on this device. The exported calibration JSON has salted ids only:
  no file names, paths, GPS, absolute times or pixels.

## Candidate models

All numbers below come from the same run (`results/bench-2026-12-04T11-52-31-333Z.json`). Environment: headless Chromium 159.0.8154.6 (Playwright), Windows 11, 12 logical cores, 16 GB, Node 24.16, `crossOriginIsolated = true`.
**WebGPU adapter: `google / swiftshader`, `isFallbackAdapter: true`.** That is a software implementation on the CPU, so every WebGPU number here is a lower bound, not a GPU measurement.
Re-measure WebGPU in headed Chrome/Edge on real GPUs; the page records the adapter in `env.webgpuAdapter`.
Input: 40 synthetic 1024×768 JPEGs, batch 1. The first image is a warm-up and is excluded.
"preprocess" in this run = decoding a 1024×768 JPEG plus the JS PIL-bicubic resize. In the real pipeline the input is the ≤ 256 px tier-1 JPEG, which is much cheaper.

| Model (id) | Source (ONNX export) | License (verified) | Verdict | Vision file | Dim | Session create | infer ms/img: WASM 1 thr / 4 thr / WebGPU |
|---|---|---|---|---|---|---|---|
| OpenAI CLIP ViT-B/32 (`clip-b32-openai`) | [Xenova/clip-vit-base-patch32](https://huggingface.co/Xenova/clip-vit-base-patch32) @6b7c523 | MIT: [openai/CLIP LICENSE](https://github.com/openai/CLIP/blob/main/LICENSE); the export is tagged `mit` | **allowed, with caveat** ¹ | int8 89 MB / fp16 176 MB | 512 | 1.0 s (int8) / 0.7 s (fp16, WebGPU) | int8: 150 / **78** / 768 ²; fp16: 323 / 134 / **33** |
| OpenCLIP ViT-B/32 LAION-2B (`clip-b32-laion2b`) | [onnx-community/CLIP-ViT-B-32-laion2B-s34B-b79K-ONNX](https://huggingface.co/onnx-community/CLIP-ViT-B-32-laion2B-s34B-b79K-ONNX) @de693d0, split with `onnx.utils.extract_model` | MIT: [model card](https://huggingface.co/laion/CLIP-ViT-B-32-laion2B-s34B-b79K) | **allowed, with caveat** ¹ | int8 96 MB ³ / fp16 176 MB ⁴ | 512 | 1.1 s | int8: 166 / **81** / 1155 ²; fp16: fails to load ⁴ |
| SigLIP base p16-224 (`siglip-b16-224`) | [Xenova/siglip-base-patch16-224](https://huggingface.co/Xenova/siglip-base-patch16-224) @4649052 | Apache-2.0: [google/siglip-base-patch16-224](https://huggingface.co/google/siglip-base-patch16-224); the export has no tag, and as a derivative it inherits Apache-2.0 | **allowed** | int8 99 MB / fp16 186 MB | 768 | 1.0 s / 0.7 s | int8: 651 / 188 / 4717 ²; fp16: 1208 / 495 / **213** |
| Apple MobileCLIP S0/S1/S2/B, MobileCLIP2 | Xenova/mobileclip_s0 … | **Apple ML Research Model License** ([LICENSE_MODELS](https://github.com/apple/ml-mobileclip/blob/main/LICENSE_MODELS)): "exclusively for Research Purposes … does not include … product development or use in any commercial product" | **forbidden**: not downloaded or measured | — | — | — | — |

¹ OpenAI's model card says *"Any deployed use case of the model — whether commercial or not — is currently out of scope"*.
LAION's card copies the same text. The license (MIT) permits the use, so this is a non-binding statement of intent, not a license term.
Still, it needs a conscious product/legal decision before we ship. SigLIP (Apache-2.0) has no such statement.
The MobileCLIP-S1 card still links `LICENSE_weights_data` (apple-ascl), but that file now returns 404. The repository's current weights license is AMLR.

² Dynamic-int8 graphs (`MatMulInteger`/`DynamicQuantizeLinear`) have no WebGPU kernels. ORT then splits the graph and copies data between CPU and GPU, which makes them 10–25× slower than on WASM (measured on SwiftShader; the effect is a missing-kernel issue and should persist on real GPUs).
Rule: **int8 must never run on the WebGPU EP** (no kernels). Loading a different file per EP is ruled out, because int8 and fp16 embeddings are not interchangeable (see "Preprocessing check" below).

³ The upstream `model_quantized.onnx` quantizes the patch-embedding Conv into `ConvInteger(int8)`. ONNX Runtime (Python CPU and WASM) has no kernel for it.
So we build our own int8 from the fp32 graph: `quantize_dynamic(MatMul only, QUInt8)`, the same scheme the Xenova exports use.

⁴ The fp16 vision graph split from the combined fp16 model fails in ORT ("Type parameter (T) of Optype (Conv) bound to different types").
Fix later: convert our fp32 split with `onnxconverter-common` (keep_io_types). This is not needed unless LAION wins.

Other measurements:

- "1st run" (warm-up): WASM 0.25–0.6 s; WebGPU fp16 0.17 s (CLIP) and 0.35 s (SigLIP). Model fetch from localhost takes < 1 s for 90–190 MB.
  In production the cold download dominates (≈ 89 MB int8 or 176 MB fp16) → planning needs a Cache Storage plan for the models.
- Throughput estimate for 1000 tier-1 images with OpenAI CLIP (inference only): about 80 s on 4-thread WASM int8, about 135 s on 4-thread WASM fp16,
  or ≤ 35 s on WebGPU fp16 (this run used SwiftShader). SigLIP takes 2.4–3.7× (WASM) to 6.4× (WebGPU) longer.

## Preprocessing check (browser vs Python reference)

`reference_check.py` embeds 4 generated images (dark noise, a phone-UI mock, a receipt mock, a flat landscape).
It uses exact HF preprocessing (PIL bicubic, shortest edge with `int()` truncation, `//2` center crop / squash for SigLIP).
The page ("verify preprocessing") embeds the same PNGs and reports the cosine similarity to the Python result:

| Path | CLIP OpenAI | CLIP LAION | SigLIP |
|---|---|---|---|
| Canvas `drawImage` smoothing (first version) | 0.92–0.99 | 0.93–0.99 | 0.90–0.99 |
| **JS port of Pillow bicubic** (`resample.ts`, current), int8 graph | **0.987–0.994** | **0.989–0.992** | **0.989–0.998** |
| **JS port of Pillow bicubic**, fp16 graph (browser WASM vs Python CPU) | **1.0000** | n/a ⁴ | **1.0000** |
| Via the prd tier-1 path (256 px long side, JPEG q 0.92) | 0.85–0.98 | 0.82–0.96 | 0.84–0.98 |
| Via the experiment "short side 224" (JPEG q 0.92) | 0.94–0.99 | 0.85–0.96 | 0.91–0.99 |

Findings:

- Browser canvas resampling is not PIL-bicubic, and on text/UI images the cosine drops to 0.90. With the Pillow port, browser and Python agree on zero-shot scores within ±0.02 on these images.
  **Production (analysis-web) must use the PIL-compatible resize** or an equivalent op inside the ONNX graph.
- **prd 3.2.1 tier-1 = "≤ 256 px long side" forces upsampling for CLIP's 224 center crop.** For example, 256×192 is upsampled ×1.17, a 160×120 EXIF thumbnail ×1.87, and a portrait screenshot 118×256 ×1.9.
  The worst cosine to the full-resolution embedding is 0.82–0.85 on the UI image. The page has a tier-1 option "experiment: short side 224" so the owner can compare duplicate and junk P/R on real photos.
  If it wins, change prd 3.2.1 to "short side ≥ 224 (or the thumbnail if ≥ 224 short side)" — a gate decision.
- **The resize port is exact:** with fp16 graphs, browser and Python agree at cosine 1.0000 and identical zero-shot scores.
  The ~0.99 residual on int8 graphs therefore comes from the int8 kernels (ORT Web vs ORT Python dynamic quantization), not from preprocessing.
- **int8 quantization moves embeddings a lot.** On identical inputs in Python, cos(int8, fp16) is 0.927–0.956 for OpenAI CLIP and 0.823–0.897 for SigLIP.
  That is the same order as the duplicate threshold (0.93), and zero-shot shifts too: SigLIP's receipt mock scores `document` 0.98 in int8 but 0.68 in fp16; OpenAI's dark image scores `accidental` 0.70 vs 0.84.
  Consequences:
  - int8 and fp16 embeddings are **not interchangeable**. The app must use one variant on every backend, or calibrate thresholds per variant (and never mix cached embeddings).
  - The current "int8 for WASM, fp16 for WebGPU" idea is ruled out unless the real-set calibration shows the int8 error is harmless.
  - Calibrate both variants on the real set: tick `quantized` and `fp16` in Analyze, then compare in the duplicates/junk tabs. The variant is part of the model key.
- Not covered yet: Chrome converts embedded ICC profiles (iPhone Display P3) to sRGB, but PIL ignores ICC. So the same real photo can feed slightly different pixels to the browser and to Python. This does not matter for calibration, because all calibration runs in the browser.
- On these synthetic images SigLIP separates the receipt as `document` (0.98), while both CLIPs call it `screenshot` (0.58–0.84). The flat "landscape" image goes to `screenshot` (OpenAI CLIP) or `accidental` (LAION, SigLIP).
  So synthetic images say nothing about real-photo quality. They only show that the prompt sets work end to end.

## Zero-shot prompts (prd 3.3)

- The prompt source is `tools/ml/prompts_src.json` (version 1). Labels and prompt counts: `travel` (14, a deliberately broad "keep" label), `screenshot` (6), `document` (8: receipts, tickets, boarding passes, passport, printed page, slides, whiteboard), `accidental` (7).
- Text encoder: the **fp32** ONNX text graph of the same model, run in Python onnxruntime with the HF `tokenizers` tokenizer (SigLIP: padding to 64 with `</s>`, as the model was trained).
  We chose onnxruntime because it avoids a ~2 GB torch install and runs exactly the exported weights.
- Ensembling, written to `prompts/<model>.json` (both forms are stored; the page can switch between them):
  - **centroid** (default): L2-normalize each prompt vector, average per label, re-normalize. Then `softmax(100 · cos)` over the 4 labels. This is CLIP-paper prompt ensembling.
  - **sum-prompts**: `softmax(100 · cos)` over all 35 prompts, then the probabilities are summed per label. This is fairer to a broad catch-all label like `travel`.
- Cosine between label centroids is 0.79–0.93 for all models, so a logit scale of 100 is needed to separate them.
  SigLIP was trained with a sigmoid loss and its own scale and bias. Applying `softmax(100·cos)` to it is a PRD convention, not its native calibration, so its thresholds must be calibrated separately.

## Aesthetic head (prd 3.5)

| Option | Embedding space | License | Status |
|---|---|---|---|
| LAION-Aesthetics **V1** linear head `sa_0_4_vit_b_32_linear.pth` ([repo](https://github.com/LAION-AI/aesthetic-predictor) @6d122ad) | **OpenAI CLIP ViT-B/32**, L2-normalized | MIT | converted without torch → `spikes/ml/public/heads/laion-aesthetic-v1-vit-b-32.json` (512 w + bias, 7 KB). The page shows the top/bottom 12 for a sanity check |
| LAION improved predictor (V2, MLP) | ViT-L/14 only | Apache-2.0 | unusable: ViT-L/14 is ~4× slower and ~300 MB+ |
| LAION ViT-B/32 / SigLIP | — | — | **no public head**. Options: (a) train a linear head offline on AVA-style scores (needs a dataset with a permissive license, which is the hard part); (b) drop the aesthetic term (weight 0.30 is redistributed by the `Σw·m/Σw` formula, prd 3.5); (c) a zero-shot "beautiful photo vs ordinary photo" prompt pair as a proxy |

So OpenAI CLIP is the only candidate that keeps prd 3.5 unchanged.

## Faces (prd 3.2.2, 3.5)

Both run in MediaPipe Tasks Vision 1.3.0 on the CPU delegate (XNNPACK) in a module worker, at 512 px. The wasm comes from `/mediapipe/` and uses the ES-module loader `forVisionTasks(base, true)`.

| Task | Model | License | Init | ms/img (synthetic, no faces) | Gives |
|---|---|---|---|---|---|
| Face Detector | `blaze_face_short_range.tflite` (230 KB) | Apache-2.0 | 0.29 s | 9.8 (p95 12.3) | boxes + 6 keypoints |
| Face Landmarker | `face_landmarker.task` (3.8 MB, float16, v1) | Apache-2.0 | 0.24 s | 10.0 (p95 12.1) | 478 landmarks + 52 blendshapes (`mouthSmile*`, `eyeBlink*`) |

On face-free images the Landmarker only runs its detector, so this result is a **lower bound**.
The per-face cost of the mesh and blendshapes must be measured on the real set: Speed tab, source "picked originals".
Preliminary view: the Landmarker is needed anyway for `faceTerm` (smile, eyes open; prd 3.5), and tier 2 only runs on survivors.
So the plan is the Landmarker for tier 2, and the Detector only if the real-set cost per face is high.
BlazeFace short-range is tuned for faces within about 2 m, so small faces in group or landscape shots may be missed (check on the real set). The full-range model is not offered for the web Detector.

## Calibration procedure (product owner)

Time needed: about 15–25 min of compute for ~1000 photos and 3 models, plus about 45–60 min of labelling.

1. Run the tooling commands above once (models, prompts, reference). Start `dev` and open the page in **desktop Chrome or Edge**.
   The trip folder can live anywhere: the page uses the browser's folder picker. `fixtures/private/trip/` is the suggested location (git-ignored).
2. **1 · Analyze:** choose the folder and keep limit 1000. Keep tier-1 = "EXIF thumb if ≥160 px (prd)", FaceDetector on, EP "WebGPU → WASM".
   Tick both `quantized` and `fp16` for each model (the variant is part of the model key; both are calibrated). Click **Analyze**.
   - HEIC files fail in Chrome with `E_DECODE_FAILED`, because this spike has no libheif. They are counted, but use JPEGs where possible.
   - The results are cached in IndexedDB. Re-runs only compute what is missing. To compare tier-1 modes, run again with "always decode" or "experiment: short side 224": each mode gets its own cache.
3. **2 · Speed:** source "picked originals" or "analysed tier-1 images", images 100, all models, WASM + WebGPU, threads `1,4`. Click Run. This gives the real per-face Landmarker cost and real ms/img.
4. **3 · Duplicates:** choose the embedding (start with `clip-b32-openai:quantized`).
   - Set the **loosest** setting (window 300 s, cosine 0.85, dHash 14). Label every group: **Correct** (all the same scene/burst; you would keep one), **Wrong** (no two are duplicates), or **Should split**.
     In split mode, clicking a photo cycles through the letters already used, then one new letter (up to Z), then "–" (unique). The same letter means duplicates; then Save.
     A label only changes relations *inside* the group. Earlier links to photos outside the group are kept.
     If a split would contradict them, the page asks before overriding.
     Stricter settings only split the loose groups further, so these labels cover every stricter setting.
   - Then use **Find missed duplicates**: page through the time-ordered list, select duplicates that were not grouped, click "Mark selected as one cluster", then "Mark page reviewed". This gives recall.
   - Open **Threshold grid**: pair precision/recall for every cosine × dHash at each window. Repeat for the other models (the labels are shared).
5. **4 · Junk:** the labelling view opens at the **loosest thresholds** (zero-shot 0.5, dark exposure < 0.20, blurry sharpNorm < 0.16).
   Every stricter setting flags a subset of these photos, so one round of labels covers the whole sweep. Keep it there while labelling.
   - For each rule, label the flagged photos: ✓ = correct, ✗ = not junk, or pick the true class from the menu.
     The list is a seeded random order, so a partial review is still a random sample. "Show more" adds 60 more.
   - Then label 2–3 random samples of **not flagged** photos: correct the real misses, then click "Another sample".
     That button first marks every still-unlabelled photo of the current sample as `ok` (sampled), so the sample counts both misses and non-misses.
     These labels are stored as `sampled`, and the recall estimate depends on them.
   - The tables show precision and recall at zero-shot 0.5/0.6/0.7, dark 0.10/0.15/0.20 and blurry 0.08/0.12/0.16.
     Each cell shows its coverage ("labelled k of n").
6. **5 · Export:** "Export calibration JSON" (salted ids, metrics, zero-shot, pair similarities, labels) and "Export benchmark JSON".
   Hand both files over. They allow every threshold decision to be recomputed offline. Labels survive reloads (localStorage) until "Reset labels".

Metrics definitions:
- Duplicate precision = labelled-duplicate pairs / predicted pairs, counted over pairs where both photos were reviewed. Recall = found / all labelled-duplicate pairs.
  Recall is optimistic unless the browse pass covered the whole trip.
- Junk precision (per rule and setting) = TP / labelled flagged photos; the cell shows the coverage "labelled k of n".
  Recall is a **stratified estimate**:
  - TP_est = precision · n_flagged.
  - FN_est = (labelled misses among photos flagged by another rule) + (labelled, non-sampled misses among not-flagged photos) + FN_sampled · |rest| / n_sampled.
    Here "rest" = the not-flagged photos except that census, and n_sampled = the randomly sampled labelled photos in it.
  - recall ≈ TP_est / (TP_est + FN_est). If every flagged photo is labelled, this reduces to TP_flagged / (TP_flagged + FN_sample · N_nonflagged / n_sampled).
  - Labels carry the `sampled` flag in the export, so the estimate can be recomputed offline.

## Real-set run (2026-12-04)

Analyze only (no labelling) on the product owner's trip (`fixtures/private/trip/`, 416 photos: 388 HEIC, 23 JPEG, 5 PNG; 148 videos and 4 DNG skipped),
headless Playwright Chromium 159, Windows 11, Ryzen 5 5600H, pool of 4 feature workers, FaceDetector on, tier-1 mode "thumb-first".
Raw: `fixtures/private/results/ml-analyze-chromium-{wasm,auto}.json` (git-ignored, aggregates only).

**HEIC support added** (`src/heic.ts`, `src/heifBoxes.ts`, `src/exifrHeic.ts` — copies of the T2 code, spikes do not import each other):
- Decode: `createImageBitmap` first (Safari decodes HEIC natively); after the first HEIC failure in a worker, HEIC goes to libheif-js
  (lazy-loaded wasm, one container parse per file). libheif applies `irot`, so the outputs are upright and EXIF orientation is never applied again.
- Tier 1: the HEIF thumbnail item (`thmb`, 416×312 / 320×240 `hvc1`, ≥ 160 px) decoded on its own → `tier1Source: heif-thumb`.
  HEICs without one (7%) get tier 1 from the 512 px tier-2 image. Tier 2 and the faces input = full libheif decode → 512 px.
  The tier-1 JPEG in IndexedDB (used by the duplicate/junk UI thumbnails and the embeddings) therefore exists for HEIC too.
- EXIF: the exifr `ftyp` > 50 bytes bug (see `docs/spikes/images.md`, real-set run) is patched; GPS needs the raw `GPS*` tags in `pick`.
  `ItemRecord` gained `decodePath` and `hasGps`; `ANALYSIS_VERSION` → 2.
- Picking ignores OS sidecars (`._*` AppleDouble, `.DS_Store`, `Thumbs.db`, `desktop.ini`) and counts them as "ignored system files".

| Metric | Result |
|---|---|
| Photos analysed / decode failures | **416 / 0** (before: 28 analysable, 388 × `E_DECODE_FAILED`) |
| Decode path | HEIC 388 × libheif · JPEG/PNG native |
| Tier-1 source | HEIC: 361 HEIF thumbnail item, 27 from tier 2 · JPEG: 16 EXIF thumbnail, 7 decode · PNG: 5 decode |
| EXIF time / GPS / Make | HEIC 388/388 · 383/388 · 388/388; JPEG 22/23 · 21/23 · 22/23; PNG time 5/5, no GPS |
| Features wall (416 photos, 4 workers) | 100–107 s |
| HEIC per photo p50 / p95 ms: meta · tier-2 (libheif full decode → 512) · tier-1 (thumb item) · faces | 2.5 / 5.8 · 846–918 / 1709–1929 · 12.9–13.4 / 21–23 · 5.6 / 9.1 |
| JPEG per photo p50 ms: meta · tier-2 · tier-1 | 1.9 · 82 · 3.5 |
| OpenAI CLIP B/32 **int8**, WASM (4 threads): load · preprocess p50 · infer p50 / p95 | 1.58 s · 12.6 ms · **78 / 83 ms** |
| OpenAI CLIP B/32 **fp16**, WASM (4 threads): load · preprocess p50 · infer p50 / p95 | 1.69 s · 14.5 ms · **132 / 139 ms** |
| Embedding wall, both variants (832 inferences, one embed worker) | ~100 s |
| EP auto (WebGPU → SwiftShader in headless): int8 · fp16 infer p50 | 772 ms · 19 ms, but fp16 raised WGSL validation errors (`f16` extension not enabled) — **fp16-on-WebGPU numbers from headless are not trustworthy**; measure in a headed browser with a real GPU |

Takeaways:
- HEIC now works end to end in Chrome-class browsers; the feature pass is dominated by the libheif full decode for tier 2 (~0.85–0.9 s p50 per
  HEIC with 4 workers busy), not by ML. T2 measured a WebCodecs HEVC tile path at ~0.27–0.30 s for the same 512 px output in Edge/Chrome with
  hardware HEVC (not ported here; the spike page keeps libheif only).
- Per-photo ML on the real set matches the synthetic baseline: int8 78 ms, fp16 132 ms on 4-thread WASM → 1000 photos ≈ 1.3 min (int8) / 2.2 min (fp16) for embeddings alone.
- Not run: labelling/calibration (P/R) — that needs the owner's labels.
- Known limitation: the Speed tab's "files" source and the faces benchmark on "files" still decode originals with `createImageBitmap`
  (HEIC fails there in Chrome); use the "items" source (tier-1 JPEGs) for HEIC sets.

## Real-set calibration (2026-12-04)

Input: `fixtures/private/results/t3-calibration-2026-12-04.json` (spike export, salted ids). 416 photos (388 HEIC), 0 decode failures.
1391 candidate pairs ≤ 300 s. Models: `clip-b32-openai`, `clip-b32-laion2b` and `siglip-b16-224`, int8 (`quantized`) only, so int8 and fp16 were not compared.
Analyze ran in headed Chrome 158 on Windows 11 with a real WebGPU adapter (AMD gcn-5), and the EP setting was most likely the default "WebGPU → WASM".
The export does not record the embedding EP.
Duplicate labels: all 416 photos were reviewed, giving 53 clusters, 273 photos (66%) in multi-photo clusters and 1553 labelled duplicate pairs.
Junk labels: ok 394 (377 of them from random samples), blurry 6, screenshot 5, unlabelled 11.
Full aggregate report: `fixtures/private/results/t3-calibration-report.md` (git-ignored).

### How to reproduce

```
tools/ml/.venv/Scripts/python -I tools/ml/calibrate.py fixtures/private/results/t3-calibration-<date>.json fixtures/private/results/t3-calibration-report.md
```

The script uses the stdlib only and takes about 2 s. It reimplements `dups.ts` (`components`, `scoreDups`) and `junk.ts` (`classify`, `scoreJunk`), and writes aggregates only.
Its section 1, "Input validity", must pass before any other number in the report means anything.

### Method

- **Duplicates (prd 3.4).** Rule: pair within the window AND (cos ≥ T_cos OR dHash ≤ T_ham). Groups are union-find components. A pair is a true duplicate when both photos are in the same labelled cluster.
  - Sweep: window 60/120/300 s (300 s is the export's candidate window, "∞"), cos 0.80–0.97 step 0.01 or off, and dHash ≤ 6–16 or off.
  - Pair metrics: P/R/F1. Group metrics: pure groups, groups that merge ≥ 2 labelled clusters, hidden photos, *lost distinct units* (labelled clusters or unique photos hidden behind another unit's winner), and residual copies.
  - Also: pairwise AP by cosine, and a **time-only baseline** (every pair ≤ g s is a duplicate).
- **Embedding validity.** Run before anything else. Physical bursts (≤ 2 s apart, dHash ≤ 6, n = 22) must embed with a median cos ≥ 0.93; a working CLIP gives > 0.95.
  A model also fails if its pair-cosine spread (p95−p5) is < 0.05 or its zero-shot top-label std is < 0.01.
- **Junk (prd 3.3).** Rules in PRD order. Precision on labelled flagged photos, with Wilson 95% intervals. Recall uses the stratified estimate of `scoreJunk`.

### Finding 1: every embedding set is degenerate, so no ML threshold can be calibrated from this export

| Model (int8) | Pair cos min / median / max | Burst cos (n = 22) | Zero-shot | AUC vs labels |
|---|---|---|---|---|
| OpenAI CLIP B/32 | 0.996 / 0.998 / 1.000 | 0.998 | `travel` ≈ 0.20 on every photo; 203 distinct vectors of 416 | 0.52 |
| LAION CLIP B/32 | 0.751 / 0.830 / 0.921 | **0.850** | `screenshot` ≥ 0.6 on 406 of 416 photos | 0.45 |
| SigLIP B/16 | 1.000 on every pair | 1.000 | one identical vector for all 416 photos | 0.50 |

- On a varied trip, a working CLIP gives unrelated pairs a cos of roughly 0.5–0.8 and near-identical frames ≥ 0.95. Here OpenAI and SigLIP embeddings are (near-)constant.
  LAION puts near-identical frames at 0.78–0.89, and its scores do not separate duplicates from non-duplicates.
  The LAION V1 aesthetic score is 5.18–5.47 on all photos, which also means a constant input.
- The cause is the embeddings, not the tier-1 images. The failure is the same for HEIF-thumbnail, EXIF-thumbnail and decoded tier-1 inputs, and dHash computed from the same tier-1 images is sane (next finding).
- **Most likely cause: the int8 dynamic-quantized graphs ran on the WebGPU EP on a real AMD GPU.** Footnote ² above already shows that these graphs have no WebGPU kernels and get split between CPU and GPU.
  This run suggests that, besides being slow, the split output is wrong. This is not proven, because the export lacks the EP.
- Consequence: every model-dependent row of the report reduces to "all pairs in the window are similar" (OpenAI, SigLIP) or to noise (LAION).
  Model ranking, cos thresholds, zero-shot thresholds and the aesthetic head **cannot be judged from this run**.

### Finding 2: the duplicate labels describe scenes or moments, not near-identical shots

- dHash works. Pairs ≤ 2 s apart have a median Hamming distance of 7 (p25 4).
- In the labelled clusters most pairs are far apart in time and look different:

| | Value |
|---|---|
| Labelled duplicate pairs by time gap (≤ 300 s) | ≤ 2 s: 48 · 3–30 s: 243 · 31–120 s: 269 · 121–300 s: 312; another 681 pairs are > 300 s apart (only reachable through chains) |
| Cluster time span, 47 multi-photo clusters: min / p25 / median / p75 / max | 2 / 6 / 63 / 296 / 1399 s |
| Clusters spanning > 30 s | 25 of 47, holding 220 of the 273 clustered photos |
| 38-photo cluster | span ≈ 23 min; only 261 of 703 pairs are ≤ 300 s apart; dHash min / median 7 / 30 (unrelated images ≈ 32) |
| 21-photo cluster | span ≈ 18 min; 97 of 210 pairs ≤ 300 s; dHash min / median 4 / 26 |
| dHash AUC (labelled duplicate vs not) | 0.54, near chance |
| Time-only grouping "every pair ≤ 300 s" | P 0.66 · R 1.00 · F1 **0.80**, the best of all settings. It hides 336 of 416 photos and loses 110 distinct labelled units |
| PRD dHash-only degraded mode (120 s, ≤ 8) | P 0.69 · R 0.03 |

- The labels are best explained by "photos taken at the same place within a few minutes". That is a scene or moment, not the near-duplicate notion of prd 3.4 (same shot, keep one).
- The labelling setup likely pushed toward this. The owner labelled groups proposed at the loosest setting (300 s, cos 0.85) with degenerate embeddings, which is effectively all photos within 300 s chained together.
  The owner then split only some of these groups.
- **This is a product question, not a model-quality result.** Should a "duplicate" hide every photo of the same scene except one, or only repeated shots?
  The PRD already covers "best of a scene" through chapters (3.6) and carousel selection (3.7). prd 3.4 hides photos from the main set, so the owner's scene-level labels would hide 226 of 416 photos (54%) from the main set.
- The 22 clusters spanning ≤ 30 s (53 photos) are closer to bursts, but too few to calibrate on. Even there, dHash ≤ 8 finds only R 0.05, because handheld re-shots move the frame enough to change a 9×8 dHash.
  Re-shot detection therefore needs a working embedding.

### Finding 3: junk (low-confidence labels, indicative only)

The owner judged junk from thumbnails that were too small to see blur, darkness or closed eyes, so many blurry photos were probably marked `ok`.
**No junk threshold is moved on this data.** A re-label with a full-size preview is needed.

| Rule (PRD value) | Flagged | Labelled true among flagged | Comment |
|---|---|---|---|
| screenshot, PNG without `Make` (3.3.1) | 5 | 5 / 5 (Wilson 0.57–1.00) | all 5 labelled screenshots were caught by this deterministic part |
| screenshot / document / accidental zero-shot ≥ 0.60 | — | — | not evaluable: the embeddings are degenerate (LAION would flag 406 photos as screenshots) |
| accidental, exposure < 0.10 and colorfulness < 0.05 | 0 | — | no such photo in this set |
| dark, exposure < 0.15 | 1 | 0 / 1 | only 1 photo is < 0.20, so the sweep 0.10–0.20 cannot be distinguished |
| blurry, sharpnessNorm < 0.12 (no big face) | 17 | 5 / 17 → P 0.29 (0.13–0.53) | the 6 labelled-blurry photos have sharpnessNorm 0.005–0.153. At 0.08: 9 flagged, 4 TP. At 0.16: 22 flagged, 6 TP |

The low blurry precision is consistent with blur missed in the small thumbnails, so it is not evidence that the threshold is too loose.

### Recommended thresholds

| prd item | Recommendation | Basis |
|---|---|---|
| 3.4.1 window 120 s | **keep** | no valid embedding data; the scene-level labels cannot calibrate a near-duplicate window |
| 3.4.2 cos ≥ 0.93 | **keep** | the embeddings in this export are degenerate |
| 3.4.2 dHash ≤ 8 | **keep** | dHash is sane on true bursts (median 7 at ≤ 2 s), but the labels are not near-duplicate labels |
| 3.3 zero-shot 0.60 | **keep** | not evaluable (degenerate embeddings) |
| 3.3 dark 0.15, accidental 0.10 / 0.05 | **keep** | 0–1 photos in range, no signal |
| 3.3 blurry 0.12 | **keep** | labels low-confidence; the labelled-blurry photos all sit ≤ 0.153, consistent with 0.12–0.16 |
| Model choice | **unchanged preliminary choice** (OpenAI CLIP B/32) | ranking impossible from this run. Licences: OpenAI and LAION are MIT with the non-binding "deployed use" card text; SigLIP is Apache-2.0; MobileCLIP is rejected (research-only licence). Only OpenAI B/32 has an aesthetic head |

### Needed before the gate

1. **Re-run embeddings on the WASM EP.** The embedding cache key is `modelKey|itemKey` and does **not** include the EP, so first clear the page's IndexedDB `emb` store (site data).
   Otherwise the broken vectors are reused. Labels in localStorage survive this, and ids stay the same (same salt).
   Tick `fp16` as well, to compare int8 and fp16.
2. Spike fixes: put the EP into the embedding cache key and the export (`embRuns`), and refuse int8 on WebGPU in Analyze. Then run `calibrate.py` section 1 on the new export before reading anything else.
3. Owner decision, then re-label if needed: does "duplicate" mean the same shot (prd 3.4) or the same scene? If it means the same shot, re-label the duplicates with that instruction. The tool keeps cluster labels, so splitting the scene clusters into shots is enough.
4. Re-label junk with a full-size preview (blurry, dark, eyes).

## Recommendation (preliminary)

**OpenAI CLIP ViT-B/32**, using **one** precision variant for every backend. Preliminary: **fp16 (176 MB)** on both WebGPU and WASM.
fp16 is 134 ms/img on 4-thread WASM, about 2.2 min per 1000 photos. Switch to int8 (89 MB, 78 ms/img on WASM) only if the real-set duplicate and junk P/R with int8 is as good: int8 moves embeddings by cos ≈ 0.93–0.96. Reasons:

- It is the fastest of the candidates, tied with LAION (78 ms/img int8 / 134 ms/img fp16 on WASM 4 threads; 33 ms/img fp16 on WebGPU-SwiftShader). SigLIP costs 2.4–6.4× more per image, for 1000–3000 photos on phones.
- It is the **only space with an existing aesthetic head** (LAION V1, MIT), so prd 3.5 stays as written.
- License: MIT. The non-binding "deployed use out of scope" card text needs a product sign-off. If that is not acceptable, **SigLIP base** (Apache-2.0, no caveat) is the fallback.
  It is slower, has no aesthetic head, and needs its own zero-shot threshold. LAION ViT-B/32 brings the same caveat with no aesthetic head, so it has no advantage over OpenAI.
- The real-set P/R can still change this: if SigLIP's duplicate/junk F1 is clearly better, compare that gain against its speed cost at the gate.

## Open questions / follow-ups for the gate

1. Is the OpenAI/LAION card text "deployed use out of scope" acceptable (product/legal)? If not → SigLIP, and the aesthetic term changes.
2. Tier-1 size (prd 3.2.1): keep "≤ 256 px long side / EXIF thumb ≥ 160", or move to "short side ≥ 224"? Decide on real-set P/R (both modes are on the page).
3. Model variant: a single precision for all backends is required, because int8 and fp16 embeddings differ by cos 0.93–0.96. Choose fp16 (176 MB, slower on WASM, fast on GPU) or int8 (89 MB; very slow on WebGPU → WASM only) from the real-set calibration. Model caching via the Cache API and the first-load download size are also open (planning).
4. PIL-compatible bicubic resize (or an in-graph resize) is required in `analysis-web`. Port `spikes/ml/src/resample.ts`.
5. Not measured: Safari/iOS and Firefox (WebGPU availability, WASM threads), Android Chrome, and mobile memory for 2 ORT sessions plus MediaPipe.
6. ~~HEIC in this spike only works where `createImageBitmap` decodes it (Safari).~~ Done 2026-12-04: libheif path + HEIF thumbnail tier 1 (see "Real-set run").
   Open: port the WebCodecs HEVC tile decode (T2) for tier 2 where hardware HEVC exists.
7. Capture time: exifr returns `DateTimeOriginal` as a wall-clock time interpreted in the *browser's* time zone; `OffsetTimeOriginal` is ignored.
   Photos without EXIF use `File.lastModified` (true UTC). Time differences between two EXIF photos (the duplicate window) are correct,
   but a pair mixing an EXIF photo and a lastModified-only photo can be off by the time-zone offset. Such photos are rare in camera sets and are counted in Analyze ("EXIF time").
   Production must follow prd 3.1.6.
8. Whether `sharpnessNorm` P95 and `clippedFraction` (luma ≤ 2 or ≥ 253 of 255, our definition — the PRD gives none) behave on the real set → junk tab.
9. Prompt wording v1 is a first draft. Menus, maps and signage are deliberately left out of `document`. Review the false positives in the junk tab, then edit `prompts_src.json` and re-run `build_prompts.py`.

## Files

- `spikes/ml/` — the page (`src/`), `vite.config.ts` (COOP/COEP plus same-origin mounts; the build never copies weights), `scripts/bench.ts` (headless runner), `scripts/analyze-real.ts` (headless Analyze on a real folder), `models.json` (committed metadata),
  `public/prompts/*.json` and `public/heads/*.json` (small, committed), `public/models/` (weights, git-ignored).
- `tools/ml/` — `registry.py` (candidates, pinned revisions, license facts), `download_models.py`, `build_prompts.py`, `reference_check.py`, `calibrate.py` (offline calibration report from the export), `prompts_src.json`, `requirements.txt`, `.gitignore` (`.venv/`, `out/`).
