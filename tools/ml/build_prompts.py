"""Build the shipped ML assets of the embedding model (prd 3.3, 3.5; task T13).

Writes into packages/assets/ml/ (small, committed):
  prompts.json         zero-shot label text embeddings (prd 3.3): one L2-normalized centroid per label
                       (mean of the L2-normalized prompt vectors, re-normalized = CLIP prompt ensembling,
                       the "centroid" mode the T3 calibration used), logit scale 100; plus the subject
                       labels (prd 3.15.1, `subjectLabels` + `subjectEmbeddings`, same centroid method,
                       an independent softmax in the app); plus the aesthetic prompt sets (prd 3.16.4,
                       `aestheticPrompts` + `aestheticEmbeddings`: one L2-normalized vector per prompt, no
                       centroid — the app takes softmax(100 · cos) over all good + bad prompts and sums the good).
  scenes.json          carousel scene labels (prd 3.22.8.4) from tools/ml/scenes_src.json: `sceneLabels` +
                       `sceneEmbeddings`, same centroid method, an independent softmax averaged over a carousel in
                       core. A separate file so that prompts.json (part of the model identity = analysis cache
                       key) does not change when scenes do.
  aesthetic-head.json  LAION aesthetic predictor V1 linear head for this embedding space (prd 3.5), copied
                       from the head JSON that download_models.py extracted from the pinned .pth.
  selfcheck.json       known-answer probe embeddings for the load-time self-check of the shipped vision
                       graph (analysis-web `validity.ts`): synthetic probe images defined by integer
                       formulas (identical in `packages/analysis-web/src/embedding/probes.ts`), embedded
                       here with the exact HF preprocessing (PIL bicubic + center crop + mean/std).

`--spike` writes the old per-model spike files (spikes/ml/public/prompts/<model>.json, incl. per-prompt
vectors) instead, for the T3 calibration page.

Why onnxruntime instead of open_clip/transformers: it avoids a ~2 GB torch install and runs exactly the
same exported graph family the browser uses. The fp32 text encoder is used (most precise).

Usage (repo root, after download_models.py):
    tools/ml/.venv/Scripts/python -I tools/ml/build_prompts.py              # shipped assets
    tools/ml/.venv/Scripts/python -I tools/ml/build_prompts.py --spike      # spike prompt files
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import onnxruntime as ort
from PIL import Image
from tokenizers import Tokenizer

sys.path.insert(0, str(Path(__file__).resolve().parent))  # works with `python -I`

from registry import HEADS_DIR, MODELS_DIR, MODELS_JSON, PROMPTS_DIR, REPO_ROOT  # noqa: E402

PROMPTS_SRC = Path(__file__).resolve().parent / "prompts_src.json"
SCENES_SRC = Path(__file__).resolve().parent / "scenes_src.json"
ASSETS_ML_DIR = REPO_ROOT / "packages" / "assets" / "ml"
LOGIT_SCALE = 100.0  # prd 3.3
TEXT_PREFERENCE = ("text.fp32", "text.fp16", "text.quantized")

# Shipped model (T3 decision 2026-12-06): OpenAI CLIP ViT-B/32, int8 ("quantized") vision graph, WASM.
SHIPPED_MODEL = "clip-b32-openai"
SHIPPED_VARIANT = "quantized"
SHIPPED_HEAD = "laion-aesthetic-v1-vit-b-32"

# Probe images of the load-time self-check. Keep in sync with packages/analysis-web/src/embedding/probes.ts.
PROBE_W, PROBE_H = 256, 192
PROBE_NAMES = ("gradient", "checker", "stripes", "dark", "page")
STRIPE_PALETTE = (
    (230, 40, 40), (40, 200, 60), (40, 80, 230), (240, 220, 40),
    (250, 250, 250), (20, 20, 20), (200, 60, 200), (40, 200, 210),
)


def l2(vec: np.ndarray) -> np.ndarray:
    return vec / np.linalg.norm(vec, axis=-1, keepdims=True)


def r6(vec: np.ndarray) -> list[float]:
    return [round(float(x), 6) for x in vec]


class TextEncoder:
    def __init__(self, model: dict):
        model_dir = MODELS_DIR / model["id"]
        self.key = next(k for k in TEXT_PREFERENCE if k in model["files"] and (MODELS_DIR.parent / model["files"][k]["path"]).exists())
        self.file = model["files"][self.key]
        self.session = ort.InferenceSession(str(MODELS_DIR.parent / self.file["path"]), providers=["CPUExecutionProvider"])
        self.input_names = [i.name for i in self.session.get_inputs()]
        outputs = [o.name for o in self.session.get_outputs()]
        self.output = "text_embeds" if "text_embeds" in outputs else ("pooler_output" if "pooler_output" in outputs else outputs[0])
        self.tokenizer = Tokenizer.from_file(str(model_dir / "tokenizer.json"))
        cfg = model["textConfig"]
        self.tokenizer.enable_truncation(cfg["maxLength"])
        if cfg["padToMax"]:
            pad_token = self.tokenizer.id_to_token(1) or "</s>"
            self.tokenizer.enable_padding(length=cfg["maxLength"], pad_id=1, pad_token=pad_token)
        else:
            self.tokenizer.no_padding()

    def encode(self, text: str) -> np.ndarray:
        enc = self.tokenizer.encode(text)
        feeds: dict[str, np.ndarray] = {"input_ids": np.array([enc.ids], dtype=np.int64)}
        if "attention_mask" in self.input_names:
            feeds["attention_mask"] = np.array([enc.attention_mask], dtype=np.int64)
        out = self.session.run([self.output], feeds)[0].astype(np.float32)
        return l2(out.reshape(-1))


def encode_prompts(model: dict, src: dict) -> tuple[TextEncoder, list[str], dict[str, list[np.ndarray]], dict[str, np.ndarray]]:
    encoder = TextEncoder(model)
    labels = list(src["labels"].keys())
    prompt_vectors = {label: [encoder.encode(p) for p in src["labels"][label]] for label in labels}
    centroids = {label: l2(np.mean(np.stack(v), axis=0)) for label, v in prompt_vectors.items()}
    dim = int(next(iter(centroids.values())).shape[0])
    if dim != model["embeddingDim"]:
        raise SystemExit(f"{model['id']}: text dim {dim} != image dim {model['embeddingDim']}")
    sims = np.stack([centroids[l] for l in labels]) @ np.stack([centroids[l] for l in labels]).T
    print(f"[{model['id']}] encoder={encoder.key} dim={dim} label-centroid cosine:")
    for i, label in enumerate(labels):
        print(f"   {label:>11}: " + " ".join(f"{sims[i, j]:.3f}" for j in range(len(labels))))
    return encoder, labels, prompt_vectors, centroids


def encode_centroids(encoder: TextEncoder, src: dict, group: str) -> tuple[list[str], dict[str, np.ndarray]]:
    """Centroids of an independent label group: subjects (prd 3.15.1) or scenes (prd 3.22.8.4).
    Same method as the junk labels (mean of L2 prompt vectors, then L2)."""
    labels = list(src[group].keys())
    centroids = {label: l2(np.mean(np.stack([encoder.encode(p) for p in src[group][label]]), axis=0)) for label in labels}
    sims = np.stack([centroids[l] for l in labels]) @ np.stack([centroids[l] for l in labels]).T
    print(f"   {group}-centroid cosine:")
    for i, label in enumerate(labels):
        print(f"   {label:>11}: " + " ".join(f"{sims[i, j]:.3f}" for j in range(len(labels))))
    return labels, centroids


def encode_aesthetic(encoder: TextEncoder, src: dict) -> tuple[dict[str, list[str]], dict[str, list[np.ndarray]]]:
    """Aesthetic prompt sets (prd 3.16.4): one L2-normalized text vector per prompt, good and bad."""
    prompts = {group: list(src["aesthetic"][group]) for group in ("good", "bad")}
    vectors = {group: [encoder.encode(p) for p in texts] for group, texts in prompts.items()}
    good, bad = np.stack(vectors["good"]), np.stack(vectors["bad"])
    print(f"   aesthetic prompts: good-good cos {np.round(good @ good.T, 3)[np.triu_indices(len(good), 1)].mean():.3f}, "
          f"good-bad cos {(good @ bad.T).mean():.3f}")
    return prompts, vectors


def build_spike(model: dict, src: dict) -> dict:
    encoder, labels, prompt_vectors, centroids = encode_prompts(model, src)
    return {
        "modelId": model["id"],
        "embeddingDim": model["embeddingDim"],
        "logitScale": LOGIT_SCALE,
        "ensemble": "mean-of-l2-normalized-prompts-then-l2",
        "labels": labels,
        "prompts": src["labels"],
        "labelEmbeddings": {label: r6(v) for label, v in centroids.items()},
        "promptEmbeddings": {label: [r6(v) for v in vs] for label, vs in prompt_vectors.items()},
        "promptsVersion": src["version"],
        "promptsSha256": hashlib.sha256(PROMPTS_SRC.read_bytes()).hexdigest(),
        "textEncoder": {"file": encoder.file["path"], "sha256": encoder.file["sha256"], "output": encoder.output},
        "generatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
    }


def build_prompts_asset(model: dict, src: dict) -> dict:
    encoder, labels, _, centroids = encode_prompts(model, src)
    # Calibration continuity: the T3 thresholds were calibrated with the spike prompt file.
    spike = PROMPTS_DIR / f"{model['id']}.json"
    if spike.exists():
        old = json.loads(spike.read_text(encoding="utf-8"))["labelEmbeddings"]
        drift = max(float(np.abs(np.array(old[l]) - centroids[l]).max()) for l in labels)
        print(f"   max |centroid - spike centroid| = {drift:.2e}")
    subject_labels, subject_centroids = encode_centroids(encoder, src, "subjects")
    aesthetic_prompts, aesthetic_vectors = encode_aesthetic(encoder, src)
    return {
        "$comment": "Generated by tools/ml/build_prompts.py. Zero-shot label set (prd 3.3); softmax over all labels. Subject labels (prd 3.15.1): a second, independent softmax. Aesthetic prompts (prd 3.16.4): softmax over every good + bad prompt vector, value = summed good probability.",
        "modelId": model["id"],
        "embeddingDim": model["embeddingDim"],
        "logitScale": LOGIT_SCALE,
        "ensemble": "mean-of-l2-normalized-prompts-then-l2",
        "labels": labels,
        "prompts": src["labels"],
        "labelEmbeddings": {label: r6(v) for label, v in centroids.items()},
        "subjectLabels": subject_labels,
        "subjectPrompts": src["subjects"],
        "subjectEmbeddings": {label: r6(v) for label, v in subject_centroids.items()},
        "aestheticPrompts": aesthetic_prompts,
        "aestheticEmbeddings": {group: [r6(v) for v in vs] for group, vs in aesthetic_vectors.items()},
        "promptsVersion": src["version"],
        "promptsSha256": hashlib.sha256(PROMPTS_SRC.read_bytes()).hexdigest(),
        "textEncoder": {"file": encoder.file["path"].split("/", 1)[1], "sha256": encoder.file["sha256"], "output": encoder.output},
    }


def build_scenes_asset(model: dict) -> dict:
    """Carousel scene centroids (prd 3.22.8.4), outside prompts.json so the model identity is unchanged."""
    src = json.loads(SCENES_SRC.read_text(encoding="utf-8"))
    labels, centroids = encode_centroids(TextEncoder(model), src, "scenes")
    return {
        "$comment": "Generated by tools/ml/build_prompts.py from tools/ml/scenes_src.json. Carousel scene labels (prd 3.22.8.4): per slide softmax(logitScale · cos) over the label centroids, averaged over the slides in core.",
        "modelId": model["id"],
        "embeddingDim": model["embeddingDim"],
        "logitScale": LOGIT_SCALE,
        "ensemble": "mean-of-l2-normalized-prompts-then-l2",
        "version": src["version"],
        "sceneLabels": labels,
        "scenePrompts": src["scenes"],
        "sceneEmbeddings": {label: r6(v) for label, v in centroids.items()},
        "sha256": hashlib.sha256(SCENES_SRC.read_bytes()).hexdigest(),
    }


def build_head_asset() -> dict:
    head = json.loads((HEADS_DIR / f"{SHIPPED_HEAD}.json").read_text(encoding="utf-8"))
    return {
        "$comment": "Generated by tools/ml/build_prompts.py from the head extracted by download_models.py. prd 3.5.",
        **{k: head[k] for k in ("id", "embeddingModel", "inputDim", "normalizeInput", "weights", "bias", "source", "sourceSha256", "license")},
    }


def probe_image(name: str) -> Image.Image:
    """Integer-only formulas; must match probes.ts pixel for pixel."""
    y, x = np.mgrid[0:PROBE_H, 0:PROBE_W]
    img = np.zeros((PROBE_H, PROBE_W, 3), dtype=np.int64)
    if name == "gradient":
        img[..., 0] = x * 255 // (PROBE_W - 1)
        img[..., 1] = y * 255 // (PROBE_H - 1)
        img[..., 2] = 128
    elif name == "checker":
        v = np.where(((x // 16) + (y // 16)) % 2 == 0, 255, 0)
        img[...] = v[..., None]
    elif name == "stripes":
        palette = np.array(STRIPE_PALETTE)
        img[...] = palette[(x // 32) % len(STRIPE_PALETTE)]
    elif name == "dark":
        for c in range(3):
            img[..., c] = (x * 7 + y * 13 + c * 5) % 24
    elif name == "page":
        ink = (y % 12 < 3) & (x >= 16) & (x < 240) & (((x // 8) + (y // 12)) % 5 != 0)
        img[...] = np.where(ink, 30, 250)[..., None]
    else:
        raise KeyError(name)
    return Image.fromarray(img.astype(np.uint8), "RGB")


def preprocess(img: Image.Image, cfg: dict) -> np.ndarray:
    """Exact HF CLIPImageProcessor preprocessing (same as reference_check.py)."""
    size = cfg["size"]
    w, h = img.size
    nw, nh = (size, int(size * h / w)) if w <= h else (int(size * w / h), size)
    img = img.resize((nw, nh), Image.BICUBIC)
    left, top = (nw - size) // 2, (nh - size) // 2
    img = img.crop((left, top, left + size, top + size))
    arr = np.asarray(img, dtype=np.float32) / 255.0
    arr = (arr - np.array(cfg["mean"], dtype=np.float32)) / np.array(cfg["std"], dtype=np.float32)
    return arr.transpose(2, 0, 1)[None].astype(np.float32)


def build_selfcheck_asset(model: dict) -> dict:
    file = model["files"][f"vision.{SHIPPED_VARIANT}"]
    session = ort.InferenceSession(str(MODELS_DIR.parent / file["path"]), providers=["CPUExecutionProvider"])
    probes = {}
    for name in PROBE_NAMES:
        emb = session.run(["image_embeds"], {"pixel_values": preprocess(probe_image(name), model["preprocess"])})[0].reshape(-1)
        probes[name] = r6(l2(emb))
    vecs = np.stack([probes[n] for n in PROBE_NAMES])
    print(f"   probe pair cos: {np.round((vecs @ vecs.T)[np.triu_indices(len(PROBE_NAMES), 1)], 3).tolist()}")
    return {
        "$comment": "Generated by tools/ml/build_prompts.py. Known-answer probes of the load-time self-check (T13).",
        "modelId": model["id"],
        "variant": SHIPPED_VARIANT,
        "visionSha256": file["sha256"],
        "probeSize": [PROBE_W, PROBE_H],
        "probes": probes,
    }


def write_json(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes((json.dumps(data, ensure_ascii=False) + "\n").encode("utf-8"))  # LF: sha256 in models.md
    print(f"   wrote {path.relative_to(REPO_ROOT)} ({path.stat().st_size / 1024:.0f} KB, sha256 {hashlib.sha256(path.read_bytes()).hexdigest()})")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--spike", action="store_true", help="write spike prompt files instead of shipped assets")
    parser.add_argument("--models", default="", help="(--spike) comma list; default = all in models.json")
    args = parser.parse_args()
    manifest = json.loads(MODELS_JSON.read_text(encoding="utf-8"))
    src = json.loads(PROMPTS_SRC.read_text(encoding="utf-8"))
    if args.spike:
        wanted = {m for m in args.models.split(",") if m}
        for model in manifest["embeddingModels"]:
            if not wanted or model["id"] in wanted:
                write_json(PROMPTS_DIR / f"{model['id']}.json", build_spike(model, src))
        return
    model = next(m for m in manifest["embeddingModels"] if m["id"] == SHIPPED_MODEL)
    write_json(ASSETS_ML_DIR / "prompts.json", build_prompts_asset(model, src))
    write_json(ASSETS_ML_DIR / "scenes.json", build_scenes_asset(model))
    write_json(ASSETS_ML_DIR / "aesthetic-head.json", build_head_asset())
    write_json(ASSETS_ML_DIR / "selfcheck.json", build_selfcheck_asset(model))


if __name__ == "__main__":
    main()
