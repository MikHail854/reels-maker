"""Fetch, verify and evaluate the face identity model (task T32, prd 3.16.3): SFace from OpenCV Zoo.

Steps (offline tooling, never shipped):
  1. Licence gate: fetch LICENSE + README of the pinned OpenCV Zoo model folder (Hugging Face mirror
     `opencv/face_recognition_sface`, same files as github.com/opencv/opencv_zoo@SFACE_GITHUB_COMMIT),
     check the LICENSE sha256 (the canonical Apache-2.0 text) and the README licence statement. Any
     mismatch stops the script (T32 gate: no integration without Apache-2.0 / compatible terms).
  2. Fetch the three published variants (fp32, static int8 `_int8`, block-quantised `_int8bq`), sha256-pinned
     (registry.EXPECTED_SHA256), into spikes/ml/public/models/sface/ (git-ignored), where
     install_app_models.py picks the shipped one up.
  3. Quantise fp32 → our own dynamic int8 (onnxruntime.quantization, uint8 weights) into tools/ml/out/sface/.
  4. Evaluate every int8 candidate against fp32: cosine of the 128-d embeddings on face crops of the
     licensed analysis-web test fixtures (planning T32: an int8 variant ships only with cosine >= 0.98),
     and CPU time per face. Writes tools/ml/out/sface/eval.json and prints the table.

Model input (OpenCV FaceRecognizerSF::feature, modules/objdetect/src/face_recognize.cpp):
`blobFromImage(aligned, 1, Size(112, 112), Scalar(0,0,0), swapRB=true)` → **RGB, 0..255 float, NCHW 1×3×112×112**;
the graph itself normalises `(x − 127.5) · 0.0078125` (initializers `scalar_op1`, `scalar_op2`). Output `fc1` 1×128,
not normalised (L2-normalise before the cosine). Alignment: 5-point similarity transform to the ArcFace 112×112 template.

The crops here are rough squares around hand-labelled face centres (not aligned): good enough to compare
precision variants of the same graph, not to measure recognition accuracy.

Result 2026-12-07 (Windows 11, Ryzen 5 5600H, onnxruntime 1.20.1 CPU, 17 fixture faces): cos to fp32 min / mean —
`int8` 0.954 / 0.975, own dynamic uint8 0.979 / 0.992 (both below the 0.98 gate), `int8bq` 0.996 / 0.999 but not
runnable as published (dangling weight inputs). Shipped: **fp32** (38.7 MB, 2 parts of <= 24 MiB, pinned URL, so CI
installs the same file with the stdlib-only install script).

Usage (repo root):  tools/ml/.venv/Scripts/python -I tools/ml/build_face_model.py
"""

from __future__ import annotations

import hashlib
import json
import sys
import time
import urllib.request
from pathlib import Path

import numpy as np
import onnxruntime as ort
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))  # works with `python -I`

from download_models import USER_AGENT, download, sha256_of  # noqa: E402
from registry import (  # noqa: E402
    EXPECTED_SHA256,
    FACE_IDENTITY_MODEL,
    MODELS_DIR,
    REPO_ROOT,
)

OUT_DIR = Path(__file__).resolve().parent / "out" / "sface"  # git-ignored
FIXTURES = REPO_ROOT / "packages" / "analysis-web" / "test" / "fixtures" / "faces"
MIN_INT8_COS = 0.98  # planning T32: below this, ship fp32 (split) or fp16 instead

# Rough face squares (centre x, centre y, side) as fractions of the image width, from the hand-labelled
# centres of analysis-web/test/faces.browser.test.ts (FACE_CENTERS); centres normalised to width/height.
CROPS: dict[str, list[tuple[float, float, float]]] = {
    "one_open.jpg": [(0.5, 0.45, 0.42)],
    "one_smile_closed.jpg": [(0.432, 0.516, 0.12)],
    "statue_closed.jpg": [(0.542, 0.203, 0.2)],
    "group6.jpg": [(0.196, 0.273, 0.08), (0.336, 0.371, 0.08), (0.435, 0.297, 0.08),
                   (0.625, 0.266, 0.08), (0.707, 0.332, 0.08), (0.82, 0.222, 0.08)],
    "group6_heads.jpg": [(0.149, 0.343, 0.11), (0.305, 0.578, 0.11), (0.416, 0.4, 0.11),
                         (0.627, 0.328, 0.11), (0.719, 0.484, 0.11), (0.845, 0.218, 0.11)],
}


def fetch_text(url: str) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=30) as response:  # noqa: S310 (pinned https URL)
        return response.read()


def licence_gate() -> None:
    """Stops unless the pinned LICENSE is the Apache-2.0 text and the README states it covers the folder."""
    lic = FACE_IDENTITY_MODEL["license"]
    text = fetch_text(lic["licenseFileUrl"])
    actual = hashlib.sha256(text).hexdigest()
    if actual != lic["licenseFileSha256"] or b"Apache License" not in text or b"Version 2.0" not in text:
        raise SystemExit(f"LICENCE GATE: {lic['licenseFileUrl']} is not the pinned Apache-2.0 text (sha256 {actual})")
    readme = fetch_text(lic["readmeUrl"])
    if lic["readmeStatement"].encode() not in readme:
        raise SystemExit(f"LICENCE GATE: README does not contain {lic['readmeStatement']!r}")
    print(f"  licence Apache-2.0 ok (LICENSE sha256 {actual[:12]}..., README statement found)")


def fetch_variants() -> dict[str, Path]:
    out: dict[str, Path] = {}
    for variant, entry in FACE_IDENTITY_MODEL["variants"].items():
        dest = MODELS_DIR / FACE_IDENTITY_MODEL["dir"] / entry["file"]
        if entry["url"] not in EXPECTED_SHA256:
            raise SystemExit(f"no pinned sha256 for {entry['url']}")
        download(entry["url"], dest)
        out[variant] = dest
    return out


def quantize_own(fp32: Path) -> Path:
    from onnxruntime.quantization import QuantType, quantize_dynamic  # noqa: PLC0415

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    dest = OUT_DIR / "sface.dynamic-uint8.onnx"
    if not dest.exists():
        # The zoo graph lists its initializers as graph inputs; the quantiser would leave the replaced
        # weights as required inputs, so drop them from the inputs first.
        import onnx  # noqa: PLC0415

        model = onnx.load(str(fp32))
        weights = {i.name for i in model.graph.initializer}
        kept = [i for i in model.graph.input if i.name not in weights]
        del model.graph.input[:]
        model.graph.input.extend(kept)
        clean = OUT_DIR / "sface.fp32.no-init-inputs.onnx"
        onnx.save(model, str(clean))
        quantize_dynamic(str(clean), str(dest), weight_type=QuantType.QUInt8)
    return dest


def crops() -> list[tuple[str, np.ndarray]]:
    """RGB 0..255 float NCHW 1×3×112×112 blobs (the SFace input format)."""
    blobs = []
    for name, faces in CROPS.items():
        img = Image.open(FIXTURES / name).convert("RGB")
        w, h = img.size
        for i, (cx, cy, side) in enumerate(faces):
            s = side * w
            box = (cx * w - s / 2, cy * h - s / 2, cx * w + s / 2, cy * h + s / 2)
            face = img.resize((112, 112), Image.BILINEAR, box=box)
            blobs.append((f"{name}#{i}", np.asarray(face, dtype=np.float32).transpose(2, 0, 1)[None]))
    return blobs


def extra_feeds(session: ort.InferenceSession) -> dict[str, np.ndarray]:
    """Zeros for declared inputs other than `data`. The published `_int8bq` graph still declares the original
    weights as graph inputs although no node reads them (they are dangling): ORT requires a feed for each,
    which makes that file unusable as is in the app (it feeds `data` only)."""
    feeds = {}
    for i in session.get_inputs():
        if i.name != "data":
            shape = [d if isinstance(d, int) else 1 for d in i.shape]
            feeds[i.name] = np.zeros(shape, dtype=np.float32)
    return feeds


def embed(session: ort.InferenceSession, blob: np.ndarray) -> np.ndarray:
    v = session.run(["fc1"], {"data": blob, **extra_feeds(session)})[0].reshape(-1).astype(np.float64)
    return v / np.linalg.norm(v)


def evaluate(models: dict[str, Path]) -> dict:
    blobs = crops()
    sessions = {k: ort.InferenceSession(str(p), providers=["CPUExecutionProvider"]) for k, p in models.items()}
    ref = {name: embed(sessions["fp32"], b) for name, b in blobs}
    result: dict = {"faces": len(blobs), "variants": {}}
    for variant, session in sessions.items():
        cos = [float(embed(session, b) @ ref[name]) for name, b in blobs]
        t0 = time.perf_counter()
        for _ in range(5):
            for _, b in blobs:
                session.run(["fc1"], {"data": b, **extra_feeds(session)})
        ms = (time.perf_counter() - t0) * 1000 / (5 * len(blobs))
        result["variants"][variant] = {
            "file": models[variant].name,
            "sizeBytes": models[variant].stat().st_size,
            "sha256": sha256_of(models[variant]),
            "cosToFp32Min": round(min(cos), 5),
            "cosToFp32Mean": round(sum(cos) / len(cos), 5),
            "msPerFaceCpu": round(ms, 2),
            "danglingInputs": len(extra_feeds(session)),
        }
    return result


def main() -> None:
    ort.set_default_logger_severity(3)  # the zoo graphs list initializers as inputs: one warning per weight
    print("SFace (OpenCV Zoo face_recognition_sface_2021dec), T32")
    licence_gate()
    models = fetch_variants()
    models["dynamic-uint8 (own)"] = quantize_own(models["fp32"])
    result = evaluate(models)
    result["minInt8Cos"] = MIN_INT8_COS
    result["onnxruntime"] = ort.__version__
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    (OUT_DIR / "eval.json").write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    print(f"  {'variant':<20} {'size MB':>8} {'cos min':>8} {'cos mean':>9} {'ms/face':>8} {'dangling':>8}")
    for variant, r in result["variants"].items():
        ok = "" if variant == "fp32" or r["cosToFp32Min"] >= MIN_INT8_COS else "  < gate"
        print(f"  {variant:<20} {r['sizeBytes'] / 1e6:8.2f} {r['cosToFp32Min']:8.4f} {r['cosToFp32Mean']:9.4f} {r['msPerFaceCpu']:8.2f} {r['danglingInputs']:8d}{ok}")
    print(f"  shipped: {FACE_IDENTITY_MODEL['shipped']} (see packages/assets/ml/models.md); wrote {OUT_DIR / 'eval.json'}")


if __name__ == "__main__":
    main()
