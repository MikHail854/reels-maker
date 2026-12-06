"""Install the shipped model weights into apps/web/public/models/ (git-ignored), tasks T13 and T14.

The web app serves model files same-origin under /models/ (cross-origin isolation; no third-party origin
is ever contacted by the browser). This script puts the pinned, sha256-verified files there:

    clip-b32-openai/vision.quantized.onnx   OpenAI CLIP ViT-B/32 int8 (89 MB), see packages/assets/ml/models.md
    mediapipe/blaze_face_full_range.tflite  MediaPipe Face Detector, full-range (1.1 MB)
    mediapipe/face_landmarker.task          MediaPipe Face Landmarker v1 (3.8 MB)
    mediapipe/wasm/vision_wasm_module_internal.{js,wasm}
                                            MediaPipe Tasks Vision wasm (ES-module loader for workers), copied
                                            from the installed @mediapipe/tasks-vision npm package (`pnpm i` first)

A file already downloaded by download_models.py (spikes/ml/public/models/) is copied; otherwise it is
downloaded from the pinned Hugging Face revision. Both paths verify the pinned sha256.

Usage (repo root):  tools/ml/.venv/Scripts/python -I tools/ml/install_app_models.py
"""

from __future__ import annotations

import shutil
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))  # works with `python -I`

from download_models import download, sha256_of  # noqa: E402
from registry import EXPECTED_SHA256, MODELS_DIR, REPO_ROOT  # noqa: E402

APP_MODELS_DIR = REPO_ROOT / "apps" / "web" / "public" / "models"
_XC = "https://huggingface.co/Xenova/clip-vit-base-patch32/resolve/6b7c523703ae26e39be4b03774966f8571c7f523"
_MP = "https://storage.googleapis.com/mediapipe-models"

# (path below the models dir, pinned source URL) — keep in sync with CLIP_B32_INT8, FACE_DETECTOR_FULL_RANGE and
# FACE_LANDMARKER_V1 in analysis-web/src/models.ts.
SHIPPED_FILES = [
    ("clip-b32-openai/vision.quantized.onnx", f"{_XC}/onnx/vision_model_quantized.onnx"),
    ("mediapipe/blaze_face_full_range.tflite", f"{_MP}/face_detector/blaze_face_full_range/float16/1/blaze_face_full_range.tflite"),
    ("mediapipe/face_landmarker.task", f"{_MP}/face_landmarker/face_landmarker/float16/1/face_landmarker.task"),
]

# MediaPipe Tasks Vision wasm of the pinned npm version (pnpm-workspace.yaml catalog, lockfile) → models/mediapipe/wasm/.
# A different installed version fails the sha256 check: update the hashes together with the package.
MEDIAPIPE_VERSION = "1.3.0"
MEDIAPIPE_PKG_DIR = REPO_ROOT / "packages" / "analysis-web" / "node_modules" / "@mediapipe" / "tasks-vision"
MEDIAPIPE_WASM = {
    "vision_wasm_module_internal.js": "60f92fa181c2f69b390936f1ecc8951279ecfb77758fe523be4963b600b11bb7",
    "vision_wasm_module_internal.wasm": "d3c2e60a107080fe70d88992e7e688f26c4c549d7114ade2a72911957040a747",
}


def install(rel: str, url: str) -> None:
    dest = APP_MODELS_DIR / rel
    expected = EXPECTED_SHA256[url]
    if dest.exists() and sha256_of(dest) == expected:
        print(f"  ok      {dest.relative_to(REPO_ROOT)}")
        return
    spike_copy = MODELS_DIR / rel
    if spike_copy.exists() and sha256_of(spike_copy) == expected:
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(spike_copy, dest)
        print(f"  copied  {spike_copy.relative_to(REPO_ROOT)} -> {dest.relative_to(REPO_ROOT)}")
        return
    download(url, dest)  # verifies the pinned sha256, deletes the file on mismatch


def install_mediapipe_wasm() -> None:
    dest_dir = APP_MODELS_DIR / "mediapipe" / "wasm"
    for name, expected in MEDIAPIPE_WASM.items():
        src = MEDIAPIPE_PKG_DIR / "wasm" / name
        if not src.exists():
            raise SystemExit(f"{src} not found: run `pnpm i` first")
        if sha256_of(src) != expected:
            raise SystemExit(f"{src}: sha256 differs from @mediapipe/tasks-vision {MEDIAPIPE_VERSION}; update MEDIAPIPE_WASM")
        dest = dest_dir / name
        if dest.exists() and sha256_of(dest) == expected:
            print(f"  ok      {dest.relative_to(REPO_ROOT)}")
            continue
        dest_dir.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(src, dest)
        print(f"  copied  {name} -> {dest.relative_to(REPO_ROOT)}")


def main() -> None:
    for rel, url in SHIPPED_FILES:
        install(rel, url)
    install_mediapipe_wasm()


if __name__ == "__main__":
    main()
