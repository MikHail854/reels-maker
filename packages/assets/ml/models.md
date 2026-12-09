# ML models and assets — sources, licences, hashes

Used by `@trip-pack/analysis-web` (task T13: embeddings, zero-shot, aesthetics; prd 3.2.1, 3.3, 3.5; task T14: faces, prd 3.2.2;
task T32: face identities, jawOpen, prompt aesthetic, prd 3.16.3, 3.16.4).
Choice and calibration: `docs/spikes/ml.md` (T3, final calibration 2026-12-06), planning §3.

All model files are static assets served **same-origin** by the app (no third-party origin at runtime,
cross-origin isolation). No user data leaves the device.

## Embedding model (weights not committed)

| Item | Value |
|---|---|
| Model | OpenAI CLIP ViT-B/32, vision tower, **int8** (`quantized`, dynamic MatMul quantization), ONNX |
| Upstream | [openai/clip-vit-base-patch32](https://huggingface.co/openai/clip-vit-base-patch32) |
| ONNX export | [Xenova/clip-vit-base-patch32](https://huggingface.co/Xenova/clip-vit-base-patch32) @ `6b7c523703ae26e39be4b03774966f8571c7f523`, `onnx/vision_model_quantized.onnx` |
| Served as | `/models/clip-b32-openai/vision.quantized.onnx.part0..3` — split into 24 MiB parts by the install script (Cloudflare Pages 25 MiB per-file limit, `docs/deploy.md`); the loader joins them and checks the whole-file sha256 (`apps/web/public/models/`, git-ignored) |
| Size / sha256 | 89 117 001 bytes · `583fd1110a514667812fee7d684952aaf82a99b959760c8d7dca7e0ab9839299` |
| Runtime | ONNX Runtime Web 1.31.1, **WASM EP only** (WebGPU EP output is wrong, planning §3), 4 threads |
| Input / output | `pixel_values` 1×3×224×224 (shortest edge 224, PIL bicubic, center crop, CLIP mean/std) → `image_embeds` 512, L2-normalized |
| Licence | **MIT** ([openai/CLIP LICENSE](https://github.com/openai/CLIP/blob/main/LICENSE); the export is tagged `mit`) |
| Caveat | The model card says "any deployed use case of the model … is currently out of scope". The card is not part of the licence (non-binding). **Owner decision 2026-12-06: ship in the MVP, review before public launch / fundraising** (`docs/roadmap.md` → Open questions). Fallback: SigLIP base p16-224 (Apache-2.0, no such statement; needs re-calibration). |

Install the weights (pinned URL, sha256-verified; copies an existing T3 spike download when present):

```
tools/ml/.venv/Scripts/python -I tools/ml/install_app_models.py
```

The text tower (`onnx/text_model.onnx`, fp32, sha256 `3f6571f5bad13a97c469c1622e1cfc4d9aef78b79fdbfcff804ca357bfada8cc`)
and the tokenizer (`tokenizer.json`, sha256 `f7f3b7af117d467b58374797691a6438d3e6b9e9cef800dfd5dced7f697a90cd`) of the
same revision are used **offline only**, to build `prompts.json`. They are never shipped.

## Committed assets (this folder)

Built by `tools/ml/build_prompts.py` (after `tools/ml/download_models.py`). Rebuild them whenever the model,
the prompt source or the probe formulas change, and update the hashes below (the assets test checks them).

| File | Content | Licence | sha256 |
|---|---|---|---|
| `prompts.json` | Zero-shot label set (prd 3.3): `travel`, `screenshot`, `document`, `accidental`; one L2-normalized text centroid per label (mean of the L2-normalized prompt embeddings, re-normalized), logit scale 100. Prompts: `tools/ml/prompts_src.json` v3 (junk centroids identical to the T3 calibration centroids, max diff 5e-7). Also the subject set (prd 3.15.1): `subjectLabels` `people`, `landscape`, `city`, `food`, `interior`, `utility`, `nightlife`, `animal` + `subjectEmbeddings` (same centroid method; an independent softmax, logit scale 100; prompts = the trip-A probe set of planning MVP-1.2). Also the aesthetic prompt sets (prd 3.16.4, v3): `aestheticPrompts` / `aestheticEmbeddings` `good` (4) and `bad` (4), one L2-normalized vector per prompt (no centroid); the app takes softmax(100 · cos) over all 8 prompts and sums the good ones → `aestheticPrompt` 0..1. Junk and subject vectors are unchanged from v2. | Own work (CC0-1.0); derived from the MIT model above | `62d9cf9fdfac1ef67e2520b1c763bb6972402b5477000c138cc5e8352ae91e8f` |
| `scenes.json` | Carousel scene set (prd 3.22.8.4, `tools/ml/scenes_src.json` v1): `sceneLabels` `sea`, `mountains`, `oldtown`, `street`, `nature`, `food`, `night`, `snow` + `sceneEmbeddings` (5–6 prompts per label, same centroid method as `prompts.json`), logit scale 100; core takes softmax(100 · cos) per slide and averages it over a carousel. Kept out of `prompts.json` on purpose: `prompts.json` version + sha are part of the embedding-model identity (analysis cache key), and scenes never change cached features. | Own work (CC0-1.0); derived from the MIT model above | `f0bebc5171a9a4c059b2957854e57d53d43cd500e50c25a2c7cdd926204444d2` |
| `aesthetic-head.json` | LAION-Aesthetics Predictor V1, linear head on L2-normalized CLIP B/32 image embeddings (512 weights + bias), score ≈ 1..10, stored raw in the features (prd 3.15.1); core maps it (prd 3.5) | **MIT** ([LAION-AI/aesthetic-predictor](https://github.com/LAION-AI/aesthetic-predictor/blob/main/LICENSE)); source `sa_0_4_vit_b_32_linear.pth` @ `6d122adad522ab246644d9dc1c6d7a3810ee255f`, sha256 `c7b14cead230694acc7b9447974d3cad78003c72da032e402a303b6c2429e85f` | `fbf36c4457469012915b655abaa4055b7a109caf6297d6ec889103c5e696f22b` |
| `selfcheck.json` | Python reference embeddings of 5 synthetic probe images (integer formulas, `analysis-web/src/embedding/probes.ts`) for the load-time known-answer self-check of the int8 graph above | Own work (CC0-1.0) | `75a413e1605b80b9023fda0119a4ca07c949caec77860b825091d2b30779ff24` |

## Reference check (T13)

`analysis-web/test/embedReference.test.ts` embeds 5 synthetic tier-1-sized fixtures (own work, `test/fixtures/ml/`,
generated by `tools/ml/reference_check.py --fixtures`) in Node with ONNX Runtime Web WASM and compares with
ONNX Runtime Python (exact HF preprocessing). Results 2026-12-06 (Windows 11, Ryzen 5 5600H, Node, `onnxruntime-web` 1.31.1):

| Graph | Cosine to the Python reference |
|---|---|
| fp16 (same kernels → isolates preprocessing) | 1 − cos < 1e-5 on all 5 fixtures |
| **int8 (shipped)** | 0.990–0.997 (dynamic-int8 kernels differ between ORT Web and ORT Python; T3 browser: 0.987–0.994) |

## Face models (task T14; prd 2.2, 3.2.2, 3.5)

MediaPipe Tasks Vision on the CPU delegate (XNNPACK) in a pool of module workers (`analysis-web/src/faces.worker.ts`).
The **Face Detector gives count and boxes**; the **Face Landmarker runs on an enlarged crop of each face**
(1.8 × the longer box side, resampled to 256 px; at most 5 largest faces per image) and gives smile / eyesOpen from
its blendshapes — T3 decision (planning §3): the Landmarker on the whole frame missed every small face.
Model bytes are fetched by `loadModelAsset` (Cache Storage + sha256), not by MediaPipe.

| Item | Value |
|---|---|
| Detector | BlazeFace **full-range**, float16, v1 (192 px input, faces within ≈ 5 m) |
| Source | `https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_full_range/float16/1/blaze_face_full_range.tflite` (identical file: [litert-community/MediaPipe-FaceDetector-BlazeFace-Full-Range](https://huggingface.co/litert-community/MediaPipe-FaceDetector-BlazeFace-Full-Range) @ `6bc74b6a14695b84caafcfb763b14ee633f02f60`) |
| Served as / size / sha256 | `/models/mediapipe/blaze_face_full_range.tflite` · 1 083 786 bytes · `3698b18f063835bc609069ef052228fbe86d9c9a6dc8dcb7c7c2d69aed2b181b` |
| Landmarker | Face Landmarker float16 v1 (BlazeFace short-range + 478-point mesh + 52 blendshapes) |
| Source | `https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task` |
| Served as / size / sha256 | `/models/mediapipe/face_landmarker.task` · 3 758 596 bytes · `64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff` |
| Runtime | `@mediapipe/tasks-vision` 1.3.0; wasm `vision_wasm_module_internal.{js,wasm}` copied from the npm package to `/models/mediapipe/wasm-1.3.0/` (sha256 `60f92fa1…`, `d3c2e60a…`, pinned in the install script) |
| Licence | **Apache-2.0** (models: MediaPipe model cards / HF `license: apache-2.0`; runtime: npm package `LICENSE` + `NOTICE`) |

Why full-range and not the T3 short-range detector: on the T14 fixtures at tier-2 size (512 px) short-range found
**0 of 6** faces in both group shots (its 128 px input shrinks a 35 px face to ≈ 9 px), full-range found **6 of 6**,
same single-face results (Chromium 2026-12-06: short-range ≈ 4 ms/img, full-range ≈ 10 ms/img).

Definitions: smile = mean(mouthSmileLeft, mouthSmileRight); eyesOpen = 1 − mean(eyeBlinkLeft, eyeBlinkRight) (the T3
spike definition); jawOpen = the `jawOpen` blendshape (T32, prd 3.16.4); per image the mean over landmarked faces weighted by box area. Faces found but none landmarked →
smile 0, eyesOpen 1, jawOpen 0 (faceTerm 0.8 since prd 3.15.5). Boxes are normalized to the oriented (upright) frame.

**Cost** (headless Chromium via Playwright, Windows 11, Ryzen 5 5600H, CPU delegate, main thread, `group6.jpg`
512×410, median of 20 runs / 120 face crops, 2026-12-06): detector **11.0 ms/img**, Landmarker **18.2 ms per face**.
An image costs ≈ 11 + 18 × min(faces, 5) ms per worker.

Install (with the CLIP weights): `tools/ml/.venv/Scripts/python -I tools/ml/install_app_models.py`.
Test fixtures (licensed photos, 512 px): `packages/analysis-web/test/fixtures/faces/README.md`.

## Face identity model (task T32; prd 3.16.3)

On-device face recognition to tell trip members from strangers (clustering in core, T33). The identity vectors are
biometric data: stored only in the IndexedDB analysis cache (cleared with it), never exported, never in debug dumps or
eval rows.

| Item | Value |
|---|---|
| Model | SFace (MobileFaceNet trained with the SFace loss), OpenCV Zoo `face_recognition_sface_2021dec`, **fp32** ONNX (opset 11) |
| Source (pinned) | Hugging Face mirror of the zoo [opencv/face_recognition_sface](https://huggingface.co/opencv/face_recognition_sface) @ `3d7082438a6e4551e840c9b2bb60b71e8da4b524`, `face_recognition_sface_2021dec.onnx`; identical file (LFS oid) in [opencv/opencv_zoo @ `eb9f4f2d4b79b58e5513b5d25d5f0243a8357bf4`](https://github.com/opencv/opencv_zoo/tree/eb9f4f2d4b79b58e5513b5d25d5f0243a8357bf4/models/face_recognition_sface) |
| Served as | `/models/sface/face_recognition_sface_2021dec.onnx.part0..1` (24 MiB parts, joined by the loader, whole-file sha256 checked) |
| Size / sha256 | 38 696 353 bytes · `0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79` |
| Licence | **Apache-2.0** — `LICENSE` of the model folder (sha256 `cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30`, the Apache-2.0 text) and the README: "All files in this directory are licensed under Apache 2.0 License". Checked by `tools/ml/build_face_model.py` (licence gate) on 2026-12-07. |
| Training data (provenance note) | Neither the zoo README nor the model card names the training set of these weights; the SFace paper (Zhong et al., [arXiv:2205.12010](https://arxiv.org/abs/2205.12010)) trains on public face sets including MS1MV2, a cleaned MS-Celeb-1M (withdrawn by Microsoft in 2019) — so treat the weights as **MS-Celeb-derived**. The weights are Apache-2.0; **record for the public-launch licence review** together with the CLIP caveat. |
| Runtime | ONNX Runtime Web 1.31.1, **WASM EP only**, 1 thread per face worker (the face pool already runs one worker per core), in `faces.worker.ts` after MediaPipe |
| Alignment | 5 Face Landmarker keypoints — iris centres 468 / 473 (eye-corner midpoints 33+133 / 362+263 without iris points), nose tip 1, mouth corners 61 / 291 (anatomical: the subject's right eye/mouth corner is template point 0/3) → least-squares similarity transform (2D Umeyama, no reflection) onto the ArcFace 112×112 template (38.2946,51.6963 · 73.5318,51.5014 · 56.0252,71.7366 · 41.5493,92.3655 · 70.7299,92.2041), bilinear warp on an `OffscreenCanvas` from the 512 px tier-2 image, black border — same as OpenCV `FaceRecognizerSF::alignCrop` |
| Input / output | `data` 1×3×112×112 **RGB, 0..255 float, NCHW** (OpenCV `FaceRecognizerSF::feature` = `blobFromImage(aligned, 1, 112×112, 0, swapRB=true)` on BGR; the graph itself computes `(x − 127.5) · 0.0078125`) → `fc1` 128, L2-normalised by the app |
| Which faces | the ≤ 5 largest faces with box area ≥ 0.3 % of the frame that the Landmarker read; `Faces.identities` aligned with `boxes`, null otherwise |
| Failure | load failure → `E_MODEL_LOAD_FAILED` (warning), identities null for the run (cache tag `+identity:none`), faces otherwise unchanged |

**Variant choice** (`tools/ml/build_face_model.py`, ONNX Runtime 1.20.1 CPU, 17 rough face crops of the analysis-web face
fixtures, 2026-12-07; planning T32 gate: an int8 variant needs cosine ≥ 0.98 to fp32):

| Variant | Size | cos to fp32 min / mean | Verdict |
|---|---|---|---|
| fp32 (zoo) | 38.7 MB | 1 / 1 | **shipped** (2 parts) |
| `_int8` (zoo, static QLinear*) | 9.9 MB | 0.954 / 0.975 | below the gate |
| own dynamic uint8 (`onnxruntime.quantization.quantize_dynamic`) | 9.9 MB | 0.979 / 0.992 | below the gate; not reproducible in CI (stdlib-only install) |
| `_int8bq` (zoo, block-quantised weights) | 10.7 MB | 0.996 / 0.999 | not runnable as published: 29 dangling weight graph inputs that ORT requires to be fed |

**Accuracy smoke test** (Chromium, `faces.browser.test.ts`): the same 5 people in `group6.jpg` and `group6_heads.jpg`
(a crop of the same photo, faces ≈ 1.4× larger) — same-person cosine 0.910–0.969, highest other-person cosine 0.333.

**Cost** (headless Chromium via Playwright, Windows 11, Ryzen 5 5600H, main thread, ORT WASM 1 thread, `group6.jpg`,
median of 120 face runs, 2026-12-07): **SFace 57.7 ms per face** incl. warp + read-back (detector 12.3 ms/img,
Landmarker 20.5 ms/face in the same run). An image costs ≈ 12 + 20 × min(faces, 5) + 58 × min(large faces, 5) ms per worker.

Fetch, licence gate and variant comparison: `tools/ml/.venv/Scripts/python -I tools/ml/build_face_model.py`.
Install with the other models: `tools/ml/.venv/Scripts/python -I tools/ml/install_app_models.py`.
