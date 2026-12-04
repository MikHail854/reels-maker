"""Python reference for the browser preprocessing + a zero-shot smoke test (reels-media-pipeline §0).

Generates a few synthetic images (no third-party content) into spikes/ml/public/models/ref/ (git-ignored),
embeds them with each model's browser vision graph using the exact HF preprocessing (PIL bicubic resize,
center crop for CLIP / squash for SigLIP, mean/std), and writes ref/<model>.json. The spike page's
"Verify preprocessing" button compares its own embeddings against these (target cosine >= 0.99).

Usage (repo root):  tools/ml/.venv/Scripts/python -I tools/ml/reference_check.py [--variant quantized|fp16]
fp16 has no int8 kernels involved, so browser-vs-Python drift on fp16 isolates resize/decode error.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import numpy as np
import onnxruntime as ort
from PIL import Image, ImageDraw

sys.path.insert(0, str(Path(__file__).resolve().parent))  # works with `python -I`

from registry import MODELS_DIR, MODELS_JSON, PROMPTS_DIR  # noqa: E402

REF_DIR = MODELS_DIR / "ref"


def make_images() -> dict[str, Image.Image]:
    rng = np.random.default_rng(7)
    images: dict[str, Image.Image] = {}

    dark = (rng.random((480, 640, 3)) * 18).astype(np.uint8)
    images["dark"] = Image.fromarray(dark, "RGB")

    ui = Image.new("RGB", (390, 844), (255, 255, 255))
    d = ImageDraw.Draw(ui)
    d.rectangle([0, 0, 390, 90], fill=(0, 122, 255))
    d.text((20, 40), "9:41   Messages", fill=(255, 255, 255))
    for i in range(12):
        y = 110 + i * 60
        d.rounded_rectangle([16 if i % 2 else 120, y, 270 if i % 2 else 374, y + 44], 14, fill=(229, 229, 234) if i % 2 else (52, 199, 89))
        d.text((30 if i % 2 else 134, y + 16), f"message number {i} see you at the hotel", fill=(0, 0, 0))
    d.rectangle([0, 790, 390, 844], fill=(242, 242, 247))
    images["ui"] = ui

    doc = Image.new("RGB", (600, 800), (250, 248, 240))
    d = ImageDraw.Draw(doc)
    d.text((40, 30), "RECEIPT  #20931   TOTAL 42.50 EUR", fill=(20, 20, 20))
    for i in range(34):
        d.text((40, 70 + i * 20), f"item {i:02d} ............................................ {i * 1.37:6.2f}", fill=(30, 30, 30))
    images["document"] = doc

    land = np.zeros((600, 800, 3), dtype=np.float32)
    yy = np.linspace(0, 1, 600)[:, None]
    sky = np.array([90, 150, 230]) * (1 - 0.5 * yy[:360]) + np.array([200, 220, 255]) * 0.5 * yy[:360]
    land[:360] = sky[:, None, :]
    land[360:] = np.array([60, 130, 50]) + rng.normal(0, 12, (240, 800, 3))
    img = Image.fromarray(np.clip(land, 0, 255).astype(np.uint8), "RGB")
    ImageDraw.Draw(img).ellipse([600, 60, 700, 160], fill=(255, 230, 120))
    images["landscape"] = img
    return images


def preprocess(img: Image.Image, cfg: dict) -> np.ndarray:
    size = cfg["size"]
    if cfg["resize"] == "shortest-edge":
        w, h = img.size
        # transformers get_resize_output_image_size: long side = int(size * long / short) (truncation)
        nw, nh = (size, int(size * h / w)) if w <= h else (int(size * w / h), size)
        img = img.resize((nw, nh), Image.BICUBIC)
        left, top = (nw - size) // 2, (nh - size) // 2
        img = img.crop((left, top, left + size, top + size))
    else:
        img = img.resize((size, size), Image.BICUBIC)
    arr = np.asarray(img, dtype=np.float32) / 255.0
    arr = (arr - np.array(cfg["mean"], dtype=np.float32)) / np.array(cfg["std"], dtype=np.float32)
    return arr.transpose(2, 0, 1)[None].astype(np.float32)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--variant", default="quantized")
    args = parser.parse_args()
    REF_DIR.mkdir(parents=True, exist_ok=True)
    images = make_images()
    for name, img in images.items():
        img.save(REF_DIR / f"{name}.png")

    manifest = json.loads(MODELS_JSON.read_text(encoding="utf-8"))
    for model in manifest["embeddingModels"]:
        key = f"vision.{args.variant}"
        if key not in model["files"]:
            continue
        try:
            session = ort.InferenceSession(str(MODELS_DIR.parent / model["files"][key]["path"]), providers=["CPUExecutionProvider"])
        except Exception as err:  # noqa: BLE001 — e.g. a graph ORT cannot load; report and continue
            print(f"[{model['id']}] {key}: cannot load ({str(err)[:160]})")
            continue
        outputs = [o.name for o in session.get_outputs()]
        out_name = "image_embeds" if "image_embeds" in outputs else ("pooler_output" if "pooler_output" in outputs else outputs[0])
        prompts_path = PROMPTS_DIR / f"{model['id']}.json"
        prompts = json.loads(prompts_path.read_text(encoding="utf-8")) if prompts_path.exists() else None
        result: dict = {"modelId": model["id"], "variant": args.variant, "output": out_name, "images": {}}
        print(f"[{model['id']}] {key} output={out_name}")
        for name, img in images.items():
            emb = session.run([out_name], {"pixel_values": preprocess(img, model["preprocess"])})[0].reshape(-1)
            emb = emb / np.linalg.norm(emb)
            entry: dict = {"embedding": [round(float(x), 6) for x in emb]}
            if prompts:
                text = np.stack([prompts["labelEmbeddings"][label] for label in prompts["labels"]])
                logits = prompts["logitScale"] * (text @ emb)
                probs = np.exp(logits - logits.max())
                probs /= probs.sum()
                entry["zeroShot"] = {label: round(float(p), 4) for label, p in zip(prompts["labels"], probs)}
                print(f"   {name:>10}: " + "  ".join(f"{k}={v:.2f}" for k, v in entry["zeroShot"].items()))
            result["images"][name] = entry
        (REF_DIR / f"{model['id']}.{args.variant}.json").write_text(json.dumps(result), encoding="utf-8")


if __name__ == "__main__":
    main()
