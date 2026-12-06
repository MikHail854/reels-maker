# Spike T3: ML quality and speed

Status: **DONE (gate passed 2026-12-06).** The owner re-labelled the real trip (416 photos) on WASM with the Russian UI; see "Final calibration (2026-12-06)" for the decisions.
Chosen: **OpenAI CLIP ViT-B/32, int8 (`quantized`), WASM only**; duplicates 60 s / cos ≥ 0.93 / dHash ≤ 16; zero-shot screenshot and accidental rules removed, document zero-shot → suspect.
The sections below "Final calibration" are the history of the spike (the invalid 2026-12-04 run, the WebGPU root cause, the re-run procedure).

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
cd spikes/ml && node scripts/analyze-real.ts --folder ../../fixtures/private/trip --ep wasm   --out ../../fixtures/private/results/ml-analyze-chromium-wasm.json [--variants clip-b32-openai:quantized,clip-b32-openai:fp16] [--channel chrome] [--headed] [--allow-webgpu] [--subset heic|other] [--profile <tmp dir>] [--clear-emb]
# the output JSON has `aggregates.validity` (embedding self-check) and `aggregates.labels` (labels matched to items)
# browser vs Python reference on WebGPU too (real GPU: headed Chrome)
npx -y pnpm@10.34.9 --filter @trip-pack/spike-ml bench -- --n 40 --eps wasm,webgpu --threads 4 --variants quantized,fp16 --models clip-b32-openai --faces 0 --verify-eps wasm,webgpu --channel chrome --headed [--gol disabled|basic]
# regression: labels survive "Clear embedding cache"/"Clear IndexedDB cache" + re-Analyze (throwaway profile; counts only)
cd spikes/ml && node scripts/labels-survive.ts --folder ../../fixtures/private/trip --profile <tmp dir>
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

² Dynamic-int8 graphs (`MatMulInteger`/`DynamicQuantizeLinear`) have no WebGPU kernels. ORT then splits the graph and copies data between CPU and GPU, which makes them 10–25× slower than on WASM (measured on SwiftShader; the effect is a missing-kernel issue and should persist on real GPUs). **The WebGPU output is also wrong** (int8 and fp16), see "Root cause: ORT Web WebGPU EP"; every WebGPU number in this table is a speed number only.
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
The page UI is in Russian; button and section names below are quoted as shown on the page. Each labelling tab (1, 3, 4, 5) opens with a
«Что делать на этой вкладке» box that repeats these steps in plain Russian.

2. **«1 · Анализ»:** in «Фото поездки» choose the folder («Папка») and keep «лимит фото» 1000. Keep «миниатюра (tier-1)» = «EXIF-миниатюра, если ≥160 px (prd)»,
   the face detector («детектор лиц») on, **«способ запуска (EP)» = «WASM (проверено)»** (default).
   Defaults tick `clip-b32-openai` `quantized` and `fp16` (the variant is part of the model key; both are calibrated). Click **«Анализировать»** and wait for «Анализ завершён» in the status line.
   - WebGPU is blocked for embeddings (wrong numerics, see "Root cause"); «разрешить WebGPU EP» exists only to re-test that bug.
   - After the run, check **«Самопроверка эмбеддингов»** under the run table. A red banner or «DEGENERATE» in the «итог» column = degenerate vectors: do not label or calibrate on that model.
   - HEIC goes through libheif in Chrome/Edge (see "Real-set run").
   - The results are cached in IndexedDB. Re-runs only compute what is missing. Embeddings are cached per model:variant **and EP**.
     To compare tier-1 modes, run again with «всегда декодировать» or «эксперимент: короткая сторона 224»: each mode gets its own cache.
   - «Очистить кэш эмбеддингов» drops embeddings only; «Очистить кэш IndexedDB» drops features and embeddings. **Labels are in localStorage and survive both**
     (item ids = hash of relative path + size + mtime, unchanged by re-analysis; verified by `scripts/labels-survive.ts`).
3. **«2 · Скорость (для разработчика)»:** «источник» = «выбранные оригиналы» or «проанализированные tier-1», «изображений» 100, all models, WASM + WebGPU, «потоки» `1,4`. Click «Запустить». This gives the real per-face Landmarker cost and real ms/img.
4. **«3 · Дубликаты»:** **before relabelling, reset the old duplicate labels** on «5 · Экспорт» with **«Сбросить только разметку дубликатов»** (junk labels are kept):
   the previous duplicate labels were scene-level (Finding 2), and fixing them one by one is slower than starting over.
   The embedding defaults to the first model that passed the validity check (degenerate models are marked «DEGENERATE (испорчена), не использовать»).
   The orange box on the tab repeats the definition below with examples.
   - **Definition (prd 3.4): a duplicate is the same shot taken again** — a burst, or a re-shot seconds later with almost the same framing, where you would keep one.
     Photos of the same place or scene with a different framing are **not** duplicates (scenes are handled by chapters 3.6 and carousel selection 3.7).
   - Groups are proposed at the **PRD setting** (window 120 s, cosine ≥ 0.93, dHash ≤ 8), not the loosest one, so they do not anchor the labeller into scene groups.
     Label every group: **«✓ Все — один и тот же кадр»** (all the same shot), **«✗ Здесь нет повторов»** (no two are duplicates), or **«✂ Разделить на группы»**.
     In split mode, clicking a photo cycles through the letters already used, then one new letter (up to Z), then «–» (unique). The same letter means the same shot; then **«Сохранить разделение»**.
     A label only changes relations *inside* the group. Earlier links to photos outside the group are kept.
     If a split would contradict them, the page asks before overriding.
   - **«Ваши размеченные группы»** (collapsed section, largest first) shows the existing labelled clusters with the same buttons. If the old labels were not reset,
     split the old scene clusters into same-shot groups there («✂ Разделить на группы»), or «✗ Здесь нет повторов» if none of them are repeats.
   - Click any thumbnail for a **full-size preview** (original file, HEIC via libheif, EXIF orientation applied): wheel/pinch/double-click zoom to 100 % and beyond,
     drag to pan, ←/→ neighbours in the same list, Esc closes («100%» button = 1 image pixel per screen pixel). In split mode the preview opens from the ⤢ button and shows a «буква: …» button.
   - Then use **«Найти пропущенные дубликаты»**: page through the time-ordered list, select («выбрать» button, or in the preview) repeats that were not grouped,
     click **«Выбранные — один и тот же кадр»**, then **«Страница проверена»** (every photo of the page not marked as a repeat then counts as unique). This gives recall.
   - The collapsed **«Точность и полнота (для разработчика)»** section holds P/R and the threshold grid (every cosine × dHash at each window). Repeat for the other models (the labels are shared).
5. **«4 · Брак»:** the labelling view opens at the **loosest thresholds** (zero-shot 0.5, dark exposure < 0.20, blurry sharpNorm < 0.16).
   Rule sections are named «Скриншот» (screenshot), «Документ / фото текста» (document), «Случайный кадр (карман, палец, пол)» (accidental),
   «Слишком тёмное» (dark), «Размытое» (blurry); stored/exported label values stay the English keys.
   Every stricter setting flags a subset of these photos, so one round of labels covers the whole sweep. Keep it there while labelling.
   - For each rule, label the flagged photos: **«✓ Да, это брак»** = correct, **«✗ Нормальное фото»** = not junk, or pick the true class from the **«Другой тип брака…»** menu.
     **Always open the full-size preview** (click the thumbnail) and judge blur at «100%» — not from the thumbnail (Finding 3); the same controls are in the preview bar.
     The list is a seeded random order, so a partial review is still a random sample. «Показать ещё 60» adds 60 more.
   - Then label 2–3 random samples of **not flagged** photos («Случайная выборка фото, которые программа НЕ отметила»): mark the real misses via «Это брак, тип…», then click **«Ещё выборка»**.
     That button first marks every still-unlabelled photo of the current sample as `ok` (sampled), so the sample counts both misses and non-misses.
     These labels are stored as `sampled`, and the recall estimate depends on them.
   - The collapsed «Точность и полнота правил (для разработчика)» tables show precision and recall at zero-shot 0.5/0.6/0.7, dark 0.10/0.15/0.20 and blurry 0.08/0.12/0.16.
     Each cell shows its coverage ("labelled k of n").
6. **«5 · Экспорт»:** **«Скачать файл калибровки (JSON)»** (salted ids, metrics, zero-shot, pair similarities, labels) and **«Скачать замеры скорости (JSON)»**.
   Hand both files over. They allow every threshold decision to be recomputed offline. Labels survive reloads (localStorage) until «Сбросить всю разметку»
   («Сбросить только разметку дубликатов» / «Сбросить только разметку брака» clear one kind, with confirmation).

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

## Final calibration (2026-12-06)

Inputs (git-ignored): `fixtures/private/results/t3-calibration-2026-12-06.json`, report `t3-calibration-report-2026-12-06.md` (`calibrate.py`, aggregates only),
speed `t3-bench-real-2026-12-06.json` (source "picked originals", 100 photos, Chrome 158, Ryzen 5 5600H, 12 threads).
Labels: 416 photos reviewed for duplicates (57 multi-photo clusters, median span 8 s: 46 burst-like ≤ 30 s, 11 longer); junk: 178 labelled, 60 of them random not-flagged samples.

**Validity.** Both variants are valid: burst cos 0.946 (int8) / 0.966 (fp16), pair-cos spread 0.45, 416 distinct zero-shot vectors, AUC vs labels 0.93. Aesthetic head spreads 1.5–7.7.

**Duplicates (prd 3.4), pair P / R over all labels:**

| Setting | int8 | fp16 | dHash only |
|---|---|---|---|
| old PRD: 120 s, cos ≥ 0.93, dHash ≤ 8 | 0.71 / 0.72 | 0.54 / 0.72 | 0.75 / 0.26 |
| **new: 60 s, cos ≥ 0.93, dHash ≤ 16** | **0.80 / 0.73** (0 merged clusters, 21 lost distinct units of 416) | 0.76 / 0.62 at cos ≥ 0.95 | 0.78 / 0.49 |
| pair AP (≤ 300 s) | 0.66 | 0.59 | — |

No setting reaches P ≥ 0.95 with useful recall (int8 cos ≥ 0.97: P 1.00, R 0.06). The errors are acceptable because hidden photos are restorable ("Excluded").
Time alone is not enough: "all pairs ≤ 2 s" gives P 0.87 / R 0.28.

**Junk (prd 3.3), int8, PRD thresholds:**

| Rule | Flagged | Precision (reviewed) | Decision |
|---|---|---|---|
| screenshot: PNG without Make | 5 | 1.00 (5/5), caught 5 of 6 labelled | keep, the only screenshot rule |
| screenshot: zero-shot ≥ 0.60 | 17 | 0.29 (5/17) | **remove** |
| document: zero-shot ≥ 0.60 | 21 | 0.43 (9/21) | **suspect, not excluded** (owner decision) |
| accidental: zero-shot ≥ 0.60 | 150 | 0.00 (0/46) | **remove** (prompt does not work) |
| accidental: exposure < 0.10 and colorfulness < 0.05 | 0 | — | keep, uncalibrated |
| dark: exposure < 0.15 | 1 | — (1 labelled dark in the trip) | keep, uncalibrated |
| blurry: sharpnessNorm < 0.12 | 17 | 0.12 (1/8) | keep, uncalibrated (1 labelled blurry in the trip; re-check in T21) |

**Speed (real originals, WASM, images/s incl. preprocessing):** int8 5.6 (1 thread) / **11.1 (4 threads)**; fp16 3.1 / 7.3; SigLIP B/16 int8 1.8 / 4.8; LAION B/32 int8 5.3 / 10.8.
Faces: Detector 10.6 ms/img, Landmarker 10.6 ms/img; **the Landmarker found 0 of the 3 faces the Detector found** (small faces) → Detector for count/boxes, Landmarker on face crops (T14).
Per-face Landmarker cost is unmeasured: only 28 of 416 trip photos have a detected face.

**Preprocessing (synthetic references, int8, cos to the full-resolution embedding):** tier-1 ≤ 256 px 0.85–0.98, short side 224 0.94–0.99. Tier 1 stays ≤ 256 px (the thresholds above were calibrated on it).

**Decisions (recorded in prd 3.3, 3.4, 3.7, 3.11.6, 2.3 and planning §3):**
1. Model: OpenAI CLIP B/32 **int8**, WASM; the fp16 recommendation below is superseded (int8 is better on the labels and 1.5× faster).
2. Licence: MIT; the non-binding card caveat is accepted for the MVP, review before public launch (`docs/roadmap.md` → Open questions).
3. Duplicates: 60 s, cos ≥ 0.93, dHash ≤ 16 (also for the dHash-only degraded mode).
4. Junk: screenshot = PNG without Make; accidental = exposure/colorfulness only; document zero-shot → `TripPlan.suspects` (kept, not a carousel candidate, user confirms).
5. dark/blurry/accidental thresholds unchanged and uncalibrated (too few positives).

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
- **Cause (proven afterwards, see "Root cause: ORT Web WebGPU EP"): the graphs ran on the WebGPU EP**, whose int8 output is wrong on any adapter.
  The degeneracy is identical for HEIC, JPEG and PNG inputs (OpenAI int8 pair cos median 0.998 for HEIC–HEIC, HEIC–JPEG and JPEG–JPEG pairs alike), so the input path is not involved.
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

1. ~~Spike fixes: EP in the embedding cache key and the export (`embRuns`), refuse WebGPU, validity check.~~ Done (see "Root cause"). `ANALYSIS_VERSION` → 3.
2. **Owner re-run on WASM** (see "Owner re-run"), then run `calibrate.py` section 1 on the new export before reading anything else.
3. Re-label duplicates from scratch as **same shot** (prd 3.4; owner confirmed) after «Сбросить только разметку дубликатов».
4. Re-label junk from scratch with the full-size preview (blurry, dark, eyes) after «Сбросить только разметку брака».

## Root cause: ORT Web WebGPU EP (2026-12-04, second pass)

Setup: Windows 11, Ryzen 5 5600H, the owner's trip (416 photos: 388 HEIC, 23 JPEG, 5 PNG), `onnxruntime-web` 1.31.1, tier-1 "thumb-first", 4 WASM threads.
Headed **Chrome 158** (WebGPU adapter `amd / gcn-5`, real GPU) and headless **Chromium 159** (WebGPU adapter `google / swiftshader`, CPU).
Raw aggregates: `fixtures/private/results/v3-*.json` and `spikes/ml/results/bench-2026-12-04T17-*.json` (git-ignored).

**1. Browser vs Python reference** (`--verify-eps wasm,webgpu`, the 4 reference PNGs, cos to the Python embedding of the same graph; target ≥ 0.99):

| Graph | WASM (Chrome 158) | WebGPU, AMD gcn-5 (Chrome 158) | WebGPU, SwiftShader (Chromium 159) |
|---|---|---|---|
| OpenAI CLIP int8 | 0.987–0.994 | **0.387–0.491** | **0.384–0.492** |
| LAION CLIP int8 | 0.989–0.992 | **0.231–0.265** | **0.231–0.265** |
| SigLIP int8 | 0.989–0.998 | **0.280–0.324**, same zero-shot for every image | **0.280–0.324** |
| OpenAI CLIP fp16 | **1.0000** | **0.746–0.967** (landscape → `accidental` 0.92 instead of `screenshot` 0.84) | 0.0000 (zero vectors: no `shader-f16`) |
| SigLIP fp16 | **1.0000** | **0.730–0.996** | 0.0000 |

- int8 on WebGPU is wrong by the same amount on a real AMD GPU and on SwiftShader: an **ORT Web WebGPU EP bug** with these dynamic-quantized graphs (DynamicQuantizeLinear/MatMulInteger, partly on CPU), not a driver issue.
- `graphOptimizationLevel` `disabled` / `basic` / `all` give identical WebGPU numbers (`--gol`), so it is not a graph-fusion bug either.
- fp16 on the AMD GPU is not degenerate but drifts far beyond any duplicate threshold; on SwiftShader it outputs zeros. **WebGPU is not usable for embeddings in this ORT version, for either variant.**
- WASM agrees with Python, so our preprocessing (`resample.ts`, normalisation, NCHW layout) is correct; the same worker code feeds both EPs.

**2. Real set, embedding-validity self-check** (`src/validity.ts`; 3000 seeded random pairs; near-identical = ≤ 2 s apart and dHash ≤ 6, n = 22):

| Run | Pair cos min / median / max | Spread p95−p5 | Near-identical cos min / median / max | Zero-shot top std | Identical vectors | Aesthetic std | Verdict |
|---|---|---|---|---|---|---|---|
| int8 WASM (Chromium 159 headless / Chrome 158) | 0.252 / 0.538 / 0.958 | 0.339 | 0.887 / **0.946** / 0.988 | 0.171 | 0% | 1.00 | ok |
| fp16 WASM (both) | 0.257 / 0.542 / 0.970 | 0.325 | 0.925 / **0.966** / 0.990 | 0.139 | 0% | 0.94 | ok |
| int8 WebGPU (Chrome 158, AMD) | 0.996 / 0.998 / 1.000 | **0.002** | 0.997 / 0.998 / 1.000 | 0.020 | **51%** | 0.05 | **DEGENERATE** (= the owner's export) |
| fp16 WebGPU (Chrome 158, AMD) | 0.350 / 0.646 / 0.976 | 0.280 | 0.933 / 0.961 / 0.992 | 0.179 | 0% | 0.97 | passes the aggregate check, **but wrong** (next table) |

By input path (pair cos median, HEIC–HEIC vs non-HEIC pairs): int8 WASM 0.533 vs 0.555; int8 WebGPU 0.998 vs 0.998. The HEIC path (libheif, HEIF thumbnail item) behaves like JPEG/PNG.

**3. Per-item agreement** (cos between two runs on the same 416 tier-1 images, min / median / max):

| Pair | Agreement |
|---|---|
| fp16 WebGPU vs fp16 WASM | 0.511 / **0.769** / 0.918 |
| int8 WebGPU vs int8 WASM | 0.219 / **0.393** / 0.499 |
| int8 WASM vs fp16 WASM (quantization error on real photos) | 0.769 / **0.889** / 0.964 |

The aggregate self-check cannot catch the fp16 WebGPU drift (its vectors look like a plausible embedding space); only the reference check and this agreement can.
The int8-vs-fp16 gap on real photos (median 0.889) is larger than on the synthetic references (0.93–0.96): **int8 and fp16 are separate embedding spaces**, never mix them.

**Fixes in the spike:**
- `pipeline.effectiveEps`: WebGPU is removed from the EP list for embeddings (all variants) → WASM; Analyze shows "(WebGPU blocked)". The checkbox "allow WebGPU EP (wrong numerics, test only)" re-enables it for re-testing.
- Analyze EP default = **WASM (validated)**; model defaults = `clip-b32-openai` `quantized` + `fp16`.
- Embedding cache key = `model:variant | EP | itemKey` (itemKey contains the tier-1 mode and `ANALYSIS_VERSION`), so vectors of different EPs are never reused or mixed. `ANALYSIS_VERSION` 2 → 3.
- Embedding-validity self-check after each model (`src/validity.ts`): pairwise cos quantiles and spread, near-identical frames cos, zero-shot top-label stdev and per-label mean/stdev, identical-vector fraction, non-finite count, aesthetic stdev,
  plus per-item agreement with cached WASM vectors of the same model. Degenerate if median pair cos > 0.98, spread < 0.05, near-identical median < 0.93, zero-shot stdev < 0.01, > 20% identical vectors, or any NaN.
  Shown as a table plus a red banner on the Analyze tab, exposed as `__SPIKE_ANALYZE__.validity`, exported as `validity`, and degenerate models are marked in the Duplicates/Junk model selects.
- Export: `embRuns` (EP used, requested order, WebGPU-blocked flag, threads, cached count) per model:variant, plus `validity`. `calibrate.py` prints the EP per model, treats any `webgpu` run as untrusted, and warns when an export has no EP.

**Production consequence (prd 3.13 / planning §3 say "WebGPU EP → WASM"):** with ORT Web 1.31.1, embeddings must run on WASM only.
Re-test WebGPU on every ORT upgrade with `bench --verify-eps webgpu` (≥ 0.99 to the Python reference on every image) before enabling it. Speed on WASM (Chrome 158, 4 threads): int8 48 ms, fp16 122 ms per image p50, i.e. about 0.8 / 2.0 min per 1000 photos.
For reference, WebGPU on the AMD GPU would be int8 221 ms (slower than WASM: CPU/GPU split) and fp16 46 ms.

## Owner re-run

1. `npx -y pnpm@10.34.9 --filter @trip-pack/spike-ml dev`, open the printed URL in Chrome.
2. **«1 · Анализ»**: pick the trip folder. Leave the defaults: «миниатюра (tier-1)» = «EXIF-миниатюра, если ≥160 px (prd)», face detector on, **«WASM (проверено)»**, «разрешить WebGPU EP» unticked,
   models `clip-b32-openai` **quantized + fp16** ticked (others unticked). Click **«Очистить кэш эмбеддингов»** (old WebGPU vectors), then **«Анализировать»** (≈ 3–4 min; features are recomputed once because `ANALYSIS_VERSION` changed).
3. Check the **«Самопроверка эмбеддингов»** table: both rows «норма» in «итог», near-identical median ≈ 0.95–0.97, pair cos median ≈ 0.54, no red banner. EP column says `wasm`.
4. The first labels are unreliable (owner, 2026-12-04), so start both from scratch: **«5 · Экспорт»** → **«Сбросить только разметку дубликатов»** and **«Сбросить только разметку брака»**
   (each asks for confirmation and keeps the other kind; the salt and ids stay, so exports remain comparable). «Сбросить всю разметку» still deletes everything.
5. **«3 · Дубликаты»**: read the orange definition box (duplicate = repeat of the same shot, prd 3.4). Label the proposed groups (PRD setting: «✓ Все — один и тот же кадр» / «✂ Разделить на группы» / «✗ Здесь нет повторов»),
   then the «Найти пропущенные дубликаты» pass. Use the full-size preview whenever framing is unclear. («Ваши размеченные группы» shows existing clusters if you keep old labels instead.)
6. **«4 · Брак»**: label the flagged photos using the full-size preview (blur at «100%»); then 2–3 random not-flagged samples.
7. **«5 · Экспорт»** → «Скачать файл калибровки (JSON)»; then
   `tools/ml/.venv/Scripts/python -I tools/ml/calibrate.py <export.json> fixtures/private/results/t3-calibration-report.md` and read section 1 first (EP must be `wasm`).
Existing labels are kept: they are keyed by the local item id, which re-analysis does not change, and exported with the same salt.

## Recommendation (preliminary, superseded by "Final calibration (2026-12-06)")

**OpenAI CLIP ViT-B/32**, using **one** precision variant for every backend, **on WASM only** while ORT Web's WebGPU EP is wrong (see "Root cause"). Preliminary: **fp16 (176 MB)**.
fp16 is 134 ms/img on 4-thread WASM, about 2.2 min per 1000 photos. Switch to int8 (89 MB, 78 ms/img on WASM) only if the real-set duplicate and junk P/R with int8 is as good: int8 moves embeddings by cos ≈ 0.93–0.96. Reasons:

- It is the fastest of the candidates, tied with LAION (78 ms/img int8 / 134 ms/img fp16 on WASM 4 threads; 33 ms/img fp16 on WebGPU-SwiftShader). SigLIP costs 2.4–6.4× more per image, for 1000–3000 photos on phones.
- It is the **only space with an existing aesthetic head** (LAION V1, MIT), so prd 3.5 stays as written.
- License: MIT. The non-binding "deployed use out of scope" card text needs a product sign-off. If that is not acceptable, **SigLIP base** (Apache-2.0, no caveat) is the fallback.
  It is slower, has no aesthetic head, and needs its own zero-shot threshold. LAION ViT-B/32 brings the same caveat with no aesthetic head, so it has no advantage over OpenAI.
- The real-set P/R can still change this: if SigLIP's duplicate/junk F1 is clearly better, compare that gain against its speed cost at the gate.

## Open questions / follow-ups for the gate

Status 2026-12-06: 1–3 decided (see "Final calibration"); 4–9 move to T13/T14/T16/T21.

1. Is the OpenAI/LAION card text "deployed use out of scope" acceptable (product/legal)? If not → SigLIP, and the aesthetic term changes.
2. Tier-1 size (prd 3.2.1): keep "≤ 256 px long side / EXIF thumb ≥ 160", or move to "short side ≥ 224"? Decide on real-set P/R (both modes are on the page).
3. Model variant: a single precision for all backends is required, because int8 and fp16 embeddings differ by cos 0.93–0.96 on the references and median 0.889 (min 0.77) on the real trip.
   **WebGPU for embeddings is off** until an ORT version passes `bench --verify-eps webgpu` (planning §3 / prd 3.13 assume "WebGPU → WASM": product/architecture decision to record). Choose fp16 (176 MB, slower on WASM, fast on GPU) or int8 (89 MB; very slow on WebGPU → WASM only) from the real-set calibration. Model caching via the Cache API and the first-load download size are also open (planning).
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

- `spikes/ml/` — the page (`src/`), `vite.config.ts` (COOP/COEP plus same-origin mounts; the build never copies weights), `scripts/bench.ts` (headless runner), `scripts/analyze-real.ts` (headless Analyze on a real folder), `scripts/labels-survive.ts` (labels survive re-analysis), `models.json` (committed metadata),
  `src/validity.ts` (embedding self-check), `src/preview.ts` + `src/preview.worker.ts` (full-size labelling preview),
  `public/prompts/*.json` and `public/heads/*.json` (small, committed), `public/models/` (weights, git-ignored).
- `tools/ml/` — `registry.py` (candidates, pinned revisions, license facts), `download_models.py`, `build_prompts.py`, `reference_check.py`, `calibrate.py` (offline calibration report from the export), `prompts_src.json`, `requirements.txt`, `.gitignore` (`.venv/`, `out/`).
