"""Install the shipped model weights into apps/web/public/models/ (git-ignored), tasks T13 and T14.

The web app serves model files same-origin under /models/ (cross-origin isolation; no third-party origin
is ever contacted by the browser). This script puts the pinned, sha256-verified files there:

    clip-b32-openai/vision.quantized.onnx   OpenAI CLIP ViT-B/32 int8 (89 MB), see packages/assets/ml/models.md
    mediapipe/blaze_face_full_range.tflite  MediaPipe Face Detector, full-range (1.1 MB)
    mediapipe/face_landmarker.task          MediaPipe Face Landmarker v1 (3.8 MB)
    sface/face_recognition_sface_2021dec.onnx
                                            OpenCV Zoo SFace face identity model, fp32 (38.7 MB, 2 parts; T32,
                                            prd 3.16.3; fetched + evaluated by build_face_model.py)
    mediapipe/wasm-<ver>/vision_wasm_module_internal.{js,wasm}
                                            MediaPipe Tasks Vision wasm (ES-module loader for workers), copied
                                            from the installed @mediapipe/tasks-vision npm package (`pnpm i` first)

A file already downloaded by download_models.py (spikes/ml/public/models/) is copied; otherwise it is
downloaded from the pinned Hugging Face revision. Both paths verify the pinned sha256.

Files larger than PART_BYTES (24 MiB) are stored split, as `<file>.part0..N-1` with no whole copy (T22):
Cloudflare Pages rejects files over 25 MiB, and dev, `vite preview` and the deployed site serve one layout.
The analysis-web loader joins the parts and verifies the whole-file sha256 (`partBytes` of CLIP_B32_INT8).
Idempotent: intact files/parts are kept; also used by CI (stdlib only, no venv needed there).

Usage (repo root):  tools/ml/.venv/Scripts/python -I tools/ml/install_app_models.py
                    python3 -I tools/ml/install_app_models.py   (CI; any Python >= 3.10)
"""

from __future__ import annotations

import hashlib
import re
import shutil
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))  # works with `python -I`

from download_models import download, sha256_of  # noqa: E402
from registry import EXPECTED_SHA256, MODELS_DIR, REPO_ROOT  # noqa: E402

APP_MODELS_DIR = REPO_ROOT / "apps" / "web" / "public" / "models"

# Cloudflare Pages per-file limit is 25 MiB; larger files are split into parts of this size.
# Keep in sync with MODEL_PART_BYTES in packages/analysis-web/src/embedding/constants.ts.
PART_BYTES = 24 * 1024 * 1024
_XC = "https://huggingface.co/Xenova/clip-vit-base-patch32/resolve/6b7c523703ae26e39be4b03774966f8571c7f523"
_MP = "https://storage.googleapis.com/mediapipe-models"
_SF = "https://huggingface.co/opencv/face_recognition_sface/resolve/3d7082438a6e4551e840c9b2bb60b71e8da4b524"

# (path below the models dir, pinned source URL) — keep in sync with CLIP_B32_INT8, FACE_DETECTOR_FULL_RANGE,
# FACE_LANDMARKER_V1 and SFACE_FP32 in analysis-web/src/models.ts.
SHIPPED_FILES = [
    ("clip-b32-openai/vision.quantized.onnx", f"{_XC}/onnx/vision_model_quantized.onnx"),
    ("mediapipe/blaze_face_full_range.tflite", f"{_MP}/face_detector/blaze_face_full_range/float16/1/blaze_face_full_range.tflite"),
    ("mediapipe/face_landmarker.task", f"{_MP}/face_landmarker/face_landmarker/float16/1/face_landmarker.task"),
    ("sface/face_recognition_sface_2021dec.onnx", f"{_SF}/face_recognition_sface_2021dec.onnx"),
]

# MediaPipe Tasks Vision wasm of the pinned npm version (pnpm-workspace.yaml catalog, lockfile) → models/mediapipe/wasm-<ver>/.
# The folder is versioned so a package bump changes the URL (no stale HTTP cache, T22): keep it in sync with
# MEDIAPIPE_WASM_BASE_URL in apps/web/src/pipeline/services.ts.
# A different installed version fails the sha256 check: update the hashes together with the package.
MEDIAPIPE_VERSION = "1.3.0"
MEDIAPIPE_PKG_DIR = REPO_ROOT / "packages" / "analysis-web" / "node_modules" / "@mediapipe" / "tasks-vision"
MEDIAPIPE_WASM = {
    "vision_wasm_module_internal.js": "60f92fa181c2f69b390936f1ecc8951279ecfb77758fe523be4963b600b11bb7",
    "vision_wasm_module_internal.wasm": "d3c2e60a107080fe70d88992e7e688f26c4c549d7114ade2a72911957040a747",
}


def part_paths(dest: Path, size: int) -> list[Path]:
    """`<dest>.part0..N-1` for a file of `size` bytes split into PART_BYTES parts."""
    count = (size + PART_BYTES - 1) // PART_BYTES
    return [dest.with_name(f"{dest.name}.part{i}") for i in range(count)]


def existing_parts(dest: Path) -> list[Path]:
    """Numbered parts `<dest>.part<i>` on disk, in index order (not download_models' `<dest>.part` temp)."""
    pattern = re.compile(rf"^{re.escape(dest.name)}\.part(\d+)$")
    found = [(int(m.group(1)), p) for p in dest.parent.glob(f"{dest.name}.part*") if (m := pattern.match(p.name))]
    return [p for _, p in sorted(found)]


def parts_intact(dest: Path, expected: str) -> bool:
    """True when the parts of `dest` exist, are full-size except the last, and join to `expected`."""
    parts = existing_parts(dest)
    if not parts or parts != part_paths(dest, sum(p.stat().st_size for p in parts)):
        return False
    if any(p.stat().st_size != PART_BYTES for p in parts[:-1]):
        return False
    digest = hashlib.sha256()
    for part in parts:
        with part.open("rb") as fh:
            for chunk in iter(lambda: fh.read(1 << 20), b""):
                digest.update(chunk)
    return digest.hexdigest() == expected


def split_file(dest: Path, expected: str) -> None:
    """Replaces the verified whole file `dest` by its parts (stale parts are removed first)."""
    for stale in existing_parts(dest):
        stale.unlink()
    parts = part_paths(dest, dest.stat().st_size)
    with dest.open("rb") as src:
        for part in parts:
            part.write_bytes(src.read(PART_BYTES))
    if not parts_intact(dest, expected):
        raise SystemExit(f"{dest}: split parts do not match the pinned sha256")
    dest.unlink()
    print(f"  split   {dest.relative_to(REPO_ROOT)} -> {len(parts)} parts of <= {PART_BYTES} bytes")


def fetch_whole(rel: str, url: str, dest: Path, expected: str) -> None:
    """Puts the verified whole file at `dest`: kept, copied from the spike download, or downloaded."""
    if dest.exists() and sha256_of(dest) == expected:
        return
    spike_copy = MODELS_DIR / rel
    if spike_copy.exists() and sha256_of(spike_copy) == expected:
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(spike_copy, dest)
        print(f"  copied  {spike_copy.relative_to(REPO_ROOT)} -> {dest.relative_to(REPO_ROOT)}")
        return
    download(url, dest)  # verifies the pinned sha256, deletes the file on mismatch


def install(rel: str, url: str) -> None:
    dest = APP_MODELS_DIR / rel
    expected = EXPECTED_SHA256[url]
    if parts_intact(dest, expected):
        dest.unlink(missing_ok=True)  # a whole copy next to the parts would be deployed too
        print(f"  ok      {dest.relative_to(REPO_ROOT)}.part*")
        return
    if dest.exists() and sha256_of(dest) == expected and dest.stat().st_size <= PART_BYTES:
        print(f"  ok      {dest.relative_to(REPO_ROOT)}")
        return
    fetch_whole(rel, url, dest, expected)
    if dest.stat().st_size > PART_BYTES:
        split_file(dest, expected)


def install_mediapipe_wasm() -> None:
    dest_dir = APP_MODELS_DIR / "mediapipe" / f"wasm-{MEDIAPIPE_VERSION}"
    for stale in (APP_MODELS_DIR / "mediapipe").glob("wasm*"):
        if stale.is_dir() and stale != dest_dir:  # older layout / version: would be deployed too
            shutil.rmtree(stale)
            print(f"  removed {stale.relative_to(REPO_ROOT)}")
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
