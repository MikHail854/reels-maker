"""Candidate model registry for the T3 ML spike (planning.md §3, prd 3.2.1).

Every entry pins a Hugging Face revision so downloads are reproducible. License facts were
verified on 2026-12-04 from the upstream model card / repository (see docs/spikes/ml.md).
"""

from __future__ import annotations

from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
SPIKE_DIR = REPO_ROOT / "spikes" / "ml"
MODELS_DIR = SPIKE_DIR / "public" / "models"  # git-ignored: weights are never committed
PROMPTS_DIR = SPIKE_DIR / "public" / "prompts"  # small JSON, committable
HEADS_DIR = SPIKE_DIR / "public" / "heads"  # small JSON, committable
MODELS_JSON = SPIKE_DIR / "models.json"  # committed metadata only

HF = "https://huggingface.co"

CLIP_MEAN = [0.48145466, 0.4578275, 0.40821073]
CLIP_STD = [0.26862954, 0.26130258, 0.27577711]

# Image-text embedding candidates. `vision`/`text` map a variant name to a repo path.
# `combined` = a single CLIPModel graph that tools/ml/download_models.py splits with onnx.utils.
EMBEDDING_MODELS: list[dict] = [
    {
        "id": "clip-b32-openai",
        "title": "OpenAI CLIP ViT-B/32",
        "repo": "Xenova/clip-vit-base-patch32",
        "revision": "6b7c523703ae26e39be4b03774966f8571c7f523",
        "upstream": "openai/clip-vit-base-patch32",
        "vision": {
            "quantized": "onnx/vision_model_quantized.onnx",
            "fp16": "onnx/vision_model_fp16.onnx",
            "fp32": "onnx/vision_model.onnx",
        },
        "text": {
            "quantized": "onnx/text_model_quantized.onnx",
            "fp16": "onnx/text_model_fp16.onnx",
            "fp32": "onnx/text_model.onnx",
        },
        "tokenizer": "tokenizer.json",
        "embeddingDim": 512,
        "preprocess": {"resize": "shortest-edge", "size": 224, "crop": "center", "mean": CLIP_MEAN, "std": CLIP_STD},
        "textConfig": {"maxLength": 77, "padToMax": False},
        "license": {
            "spdx": "MIT",
            "url": "https://github.com/openai/CLIP/blob/main/LICENSE",
            "card": "https://huggingface.co/openai/clip-vit-base-patch32",
            "exportCard": "https://huggingface.co/Xenova/clip-vit-base-patch32 (license: mit)",
            "verdict": "allowed-with-caveat",
            "note": "Code+weights MIT. The model card (non-binding) says 'any deployed use case ... is currently "
            "out of scope'; legal review advised before shipping. LAION aesthetic v1 head exists for this space.",
        },
        "aestheticHead": "laion-aesthetic-v1-vit-b-32",
    },
    {
        "id": "clip-b32-laion2b",
        "title": "OpenCLIP ViT-B/32 LAION-2B (s34B b79K)",
        "repo": "onnx-community/CLIP-ViT-B-32-laion2B-s34B-b79K-ONNX",
        "revision": "de693d0c5a5b263ae94ece9bf751e0cda14305d8",
        "upstream": "laion/CLIP-ViT-B-32-laion2B-s34B-b79K",
        "combined": {
            "quantized": "onnx/model_quantized.onnx",
            "fp16": "onnx/model_fp16.onnx",
            "fp32": "onnx/model.onnx",
        },
        # Upstream model_quantized.onnx has ConvInteger(int8) → no ORT kernel; derive our own int8.
        "requantize": True,
        "tokenizer": "tokenizer.json",
        "embeddingDim": 512,
        "preprocess": {"resize": "shortest-edge", "size": 224, "crop": "center", "mean": CLIP_MEAN, "std": CLIP_STD},
        "textConfig": {"maxLength": 77, "padToMax": False},
        "license": {
            "spdx": "MIT",
            "url": "https://huggingface.co/laion/CLIP-ViT-B-32-laion2B-s34B-b79K",
            "card": "https://huggingface.co/laion/CLIP-ViT-B-32-laion2B-s34B-b79K",
            "exportCard": "https://huggingface.co/onnx-community/CLIP-ViT-B-32-laion2B-s34B-b79K-ONNX (license: mit)",
            "verdict": "allowed-with-caveat",
            "note": "Weights MIT. Card copies OpenAI's 'deployed use out of scope' wording (non-binding). "
            "No aesthetic head for this embedding space.",
        },
        "aestheticHead": None,
    },
    {
        "id": "siglip-b16-224",
        "title": "SigLIP base patch16-224",
        "repo": "Xenova/siglip-base-patch16-224",
        "revision": "4649052661e53c7000355844105f8a1792088239",
        "upstream": "google/siglip-base-patch16-224",
        "vision": {
            "quantized": "onnx/vision_model_quantized.onnx",
            "fp16": "onnx/vision_model_fp16.onnx",
            "fp32": "onnx/vision_model.onnx",
        },
        "text": {
            "quantized": "onnx/text_model_quantized.onnx",
            "fp16": "onnx/text_model_fp16.onnx",
            "fp32": "onnx/text_model.onnx",
        },
        "tokenizer": "tokenizer.json",
        "embeddingDim": 768,
        "preprocess": {"resize": "squash", "size": 224, "crop": "none", "mean": [0.5, 0.5, 0.5], "std": [0.5, 0.5, 0.5]},
        "textConfig": {"maxLength": 64, "padToMax": True},
        "license": {
            "spdx": "Apache-2.0",
            "url": "https://huggingface.co/google/siglip-base-patch16-224",
            "card": "https://huggingface.co/google/siglip-base-patch16-224",
            "exportCard": "https://huggingface.co/Xenova/siglip-base-patch16-224 (no license tag; derivative of Apache-2.0 weights)",
            "verdict": "allowed",
            "note": "Apache-2.0 weights, no deployment restriction on the card. Sigmoid-trained: softmax(100*cos) "
            "is not its native calibration. No aesthetic head for this embedding space.",
        },
        "aestheticHead": None,
    },
]

# Rejected candidates: recorded in models.json, never downloaded.
REJECTED_MODELS: list[dict] = [
    {
        "id": "mobileclip-s0",
        "title": "Apple MobileCLIP-S0 / S1 / S2 / B, MobileCLIP2",
        "repo": "Xenova/mobileclip_s0 (ONNX), apple/MobileCLIP-S0",
        "license": {
            "spdx": "LicenseRef-apple-amlr",
            "url": "https://github.com/apple/ml-mobileclip/blob/main/LICENSE_MODELS",
            "card": "https://huggingface.co/apple/MobileCLIP-S0",
            "verdict": "forbidden",
            "note": "Code is MIT, but weights are under the Apple Machine Learning Research Model License: "
            "'exclusively for Research Purposes ... does not include any commercial exploitation, product "
            "development or use in any commercial product or service'. The S1 card still links the old "
            "LICENSE_weights_data (apple-ascl), which now 404s; the repo's current weights license is AMLR.",
        },
    }
]

AESTHETIC_HEADS: list[dict] = [
    {
        "id": "laion-aesthetic-v1-vit-b-32",
        "title": "LAION-Aesthetics Predictor V1 (linear, ViT-B/32)",
        "url": "https://raw.githubusercontent.com/LAION-AI/aesthetic-predictor/"
        "6d122adad522ab246644d9dc1c6d7a3810ee255f/sa_0_4_vit_b_32_linear.pth",
        "revision": "6d122adad522ab246644d9dc1c6d7a3810ee255f",
        "embeddingModel": "clip-b32-openai",
        "inputDim": 512,
        "license": {
            "spdx": "MIT",
            "url": "https://github.com/LAION-AI/aesthetic-predictor/blob/main/LICENSE",
            "verdict": "allowed",
            "note": "Trained on L2-normalized OpenAI CLIP ViT-B/32 image embeddings; output ~1..10.",
        },
    }
]

FACE_MODELS: list[dict] = [
    {
        "id": "face-landmarker",
        "file": "face_landmarker.task",
        "url": "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task",
        "license": {
            "spdx": "Apache-2.0",
            "url": "https://ai.google.dev/edge/mediapipe/solutions/vision/face_landmarker#models",
            "verdict": "allowed",
            "note": "Bundle: BlazeFace short-range detector + 478-point mesh + 52 blendshapes (smile/blink).",
        },
    },
    {
        "id": "face-detector",
        "file": "blaze_face_short_range.tflite",
        "url": "https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite",
        "license": {
            "spdx": "Apache-2.0",
            "url": "https://ai.google.dev/edge/mediapipe/solutions/vision/face_detector#models",
            "verdict": "allowed",
            "note": "BlazeFace short-range: boxes + 6 keypoints only (no smile/eyes). Tuned for faces within ~2 m.",
        },
    },
]


# Face identity model (task T32, prd 3.16.3). OpenCV Zoo SFace, pinned on the Hugging Face mirror of the zoo
# (`opencv/face_recognition_sface`, files identical to github.com/opencv/opencv_zoo@SFACE_GITHUB_COMMIT
# models/face_recognition_sface/, LFS oids checked 2026-12-07). tools/ml/build_face_model.py checks the licence and
# compares the variants; install_app_models.py ships `shipped`.
_SF_REV = "3d7082438a6e4551e840c9b2bb60b71e8da4b524"
_SF = f"{HF}/opencv/face_recognition_sface/resolve/{_SF_REV}"
SFACE_GITHUB_COMMIT = "eb9f4f2d4b79b58e5513b5d25d5f0243a8357bf4"
FACE_IDENTITY_MODEL: dict = {
    "id": "sface-2021dec",
    "title": "SFace (MobileFaceNet, SFace loss), OpenCV Zoo face_recognition_sface_2021dec",
    "repo": "opencv/face_recognition_sface",
    "revision": _SF_REV,
    "dir": "sface",
    "variants": {
        "fp32": {"file": "face_recognition_sface_2021dec.onnx", "url": f"{_SF}/face_recognition_sface_2021dec.onnx"},
        "int8": {"file": "face_recognition_sface_2021dec_int8.onnx", "url": f"{_SF}/face_recognition_sface_2021dec_int8.onnx"},
        "int8bq": {"file": "face_recognition_sface_2021dec_int8bq.onnx", "url": f"{_SF}/face_recognition_sface_2021dec_int8bq.onnx"},
    },
    # T32 decision (build_face_model.py, packages/assets/ml/models.md): fp32, served as 2 parts. `int8` (static,
    # QLinear*) gives cos 0.954 to fp32 and our dynamic uint8 0.979 (gate 0.98); `int8bq` (0.996) declares its
    # 29 original weights as dangling graph inputs, so ORT demands a feed for each and it cannot run as published.
    "shipped": "fp32",
    "license": {
        "spdx": "Apache-2.0",
        "licenseFileUrl": f"{_SF}/LICENSE",
        "licenseFileSha256": "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30",
        "readmeUrl": f"{_SF}/README.md",
        "readmeStatement": "All files in this directory are licensed under [Apache 2.0 License](./LICENSE).",
        "verdict": "allowed",
        "note": "Weights trained on MS-Celeb-1M-derived data (SFace paper); record for the public-launch licence review.",
    },
}


def by_id(model_id: str) -> dict:
    for entry in EMBEDDING_MODELS:
        if entry["id"] == model_id:
            return entry
    raise KeyError(f"unknown model id: {model_id}")


# Expected sha256 of every upstream artifact we fetch by default (download_models.py verifies on download and
# on cache hits; mismatch → file deleted, run fails). LFS values cross-checked against the Hugging Face API
# (`/api/models/<repo>/revision/<rev>?blobs=true`, lfs.sha256) on 2026-12-04. Unlisted URLs → warning.
_XC = f"{HF}/Xenova/clip-vit-base-patch32/resolve/6b7c523703ae26e39be4b03774966f8571c7f523"
_LA = f"{HF}/onnx-community/CLIP-ViT-B-32-laion2B-s34B-b79K-ONNX/resolve/de693d0c5a5b263ae94ece9bf751e0cda14305d8"
_SG = f"{HF}/Xenova/siglip-base-patch16-224/resolve/4649052661e53c7000355844105f8a1792088239"
EXPECTED_SHA256: dict[str, str] = {
    f"{_XC}/tokenizer.json": "f7f3b7af117d467b58374797691a6438d3e6b9e9cef800dfd5dced7f697a90cd",
    f"{_XC}/onnx/vision_model_quantized.onnx": "583fd1110a514667812fee7d684952aaf82a99b959760c8d7dca7e0ab9839299",
    f"{_XC}/onnx/vision_model_fp16.onnx": "35c4e0fb0aeee527dcde1693520b214a34424a786babd530f35366bad5844efd",
    f"{_XC}/onnx/text_model.onnx": "3f6571f5bad13a97c469c1622e1cfc4d9aef78b79fdbfcff804ca357bfada8cc",
    f"{_LA}/tokenizer.json": "6d9109cc838977f3ca94a379eec36aecc7c807e1785cd729660ca2fc0171fb35",
    f"{_LA}/onnx/model.onnx": "2cf072dd3df318189ec5d0c0e93b7a277279c10cd7838ff5593c6d93485a790e",
    f"{_LA}/onnx/model_fp16.onnx": "c8557d25bd2f0c8b69760ff210c29e3507bafc6f445f59b9c13a8a6f242b266d",
    f"{_LA}/onnx/model_quantized.onnx": "2ac8410fe198fbd003cd97460bdd68653d99c33f53311881cd306190067aee9b",
    f"{_SG}/tokenizer.json": "4a17c975210be5ab4c36b47d8dae4eefb866dbfb1e676e394aad85dc30a3ae08",
    f"{_SG}/onnx/vision_model_quantized.onnx": "ef14a954f3d57e1806666432bd9785004c1dc27100aa260eee0cb0f10a5de058",
    f"{_SG}/onnx/vision_model_fp16.onnx": "7287a8e9cbf4f2eedd66e8dc5cf584be03108f4e4a24331879ac6ef7ac7c878f",
    f"{_SG}/onnx/text_model.onnx": "3aa7fdbd20eaa8740cce17bf82913de641fcb632a768fed59f661cdcd0c32553",
    "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task":
        "64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff",
    "https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite":
        "b4578f35940bf5a1a655214a1cce5cab13eba73c1297cd78e1a04c2380b0152f",
    # T14: shipped face detector (full-range); also on HF litert-community/MediaPipe-FaceDetector-BlazeFace-Full-Range
    # @6bc74b6a14695b84caafcfb763b14ee633f02f60 with the same sha256 (checked 2026-12-06).
    "https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_full_range/float16/1/blaze_face_full_range.tflite":
        "3698b18f063835bc609069ef052228fbe86d9c9a6dc8dcb7c7c2d69aed2b181b",
    "https://raw.githubusercontent.com/LAION-AI/aesthetic-predictor/6d122adad522ab246644d9dc1c6d7a3810ee255f/sa_0_4_vit_b_32_linear.pth":
        "c7b14cead230694acc7b9447974d3cad78003c72da032e402a303b6c2429e85f",
    # T32: SFace (HF LFS sha256 = GitHub LFS oid at SFACE_GITHUB_COMMIT, checked 2026-12-07)
    f"{_SF}/face_recognition_sface_2021dec.onnx": "0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79",
    f"{_SF}/face_recognition_sface_2021dec_int8.onnx": "2b0e941e6f16cc048c20aee0c8e31f569118f65d702914540f7bfdc14048d78a",
    f"{_SF}/face_recognition_sface_2021dec_int8bq.onnx": "fb143eea07838aa532d1c95df5f69899974ea0140e1fba05e94204be13ed74ee",
}
