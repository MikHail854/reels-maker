"""Precompute zero-shot prompt text embeddings per candidate model (prd 3.3, planning.md §2 item 3).

Reads tools/ml/prompts_src.json and the downloaded ONNX text encoders + tokenizers
(tools/ml/download_models.py), writes spikes/ml/public/prompts/<model>.json (small, committable).

Why onnxruntime instead of open_clip/transformers: it avoids a ~2 GB torch install and runs exactly the
same exported graph family the browser uses. The fp32 text encoder is used by default (most precise).

Ensembling (documented in docs/spikes/ml.md): each prompt embedding is L2-normalized; a label's vector is
the re-normalized mean of its prompt vectors (CLIP paper, "prompt ensembling"). Per-prompt vectors are
also stored so the page can try the alternative "softmax over all prompts, sum per label".

Usage (repo root):  tools/ml/.venv/Scripts/python -I tools/ml/build_prompts.py [--models a,b]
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
from tokenizers import Tokenizer

sys.path.insert(0, str(Path(__file__).resolve().parent))  # works with `python -I`

from registry import MODELS_DIR, MODELS_JSON, PROMPTS_DIR, REPO_ROOT  # noqa: E402

PROMPTS_SRC = Path(__file__).resolve().parent / "prompts_src.json"
LOGIT_SCALE = 100.0  # prd 3.3
TEXT_PREFERENCE = ("text.fp32", "text.fp16", "text.quantized")


def l2(vec: np.ndarray) -> np.ndarray:
    return vec / np.linalg.norm(vec, axis=-1, keepdims=True)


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


def build(model: dict, src: dict) -> dict:
    encoder = TextEncoder(model)
    labels = list(src["labels"].keys())
    prompt_vectors: dict[str, list[np.ndarray]] = {}
    for label in labels:
        prompt_vectors[label] = [encoder.encode(p) for p in src["labels"][label]]
    centroids = {label: l2(np.mean(np.stack(v), axis=0)) for label, v in prompt_vectors.items()}

    dim = int(next(iter(centroids.values())).shape[0])
    if dim != model["embeddingDim"]:
        raise SystemExit(f"{model['id']}: text dim {dim} != image dim {model['embeddingDim']}")
    sims = np.stack([centroids[l] for l in labels]) @ np.stack([centroids[l] for l in labels]).T
    print(f"[{model['id']}] encoder={encoder.key} dim={dim} label-centroid cosine:")
    for i, label in enumerate(labels):
        print(f"   {label:>11}: " + " ".join(f"{sims[i, j]:.3f}" for j in range(len(labels))))

    def r(vec: np.ndarray) -> list[float]:
        return [round(float(x), 6) for x in vec]

    return {
        "modelId": model["id"],
        "embeddingDim": dim,
        "logitScale": LOGIT_SCALE,
        "ensemble": "mean-of-l2-normalized-prompts-then-l2",
        "labels": labels,
        "prompts": src["labels"],
        "labelEmbeddings": {label: r(v) for label, v in centroids.items()},
        "promptEmbeddings": {label: [r(v) for v in vs] for label, vs in prompt_vectors.items()},
        "promptsVersion": src["version"],
        "promptsSha256": hashlib.sha256(PROMPTS_SRC.read_bytes()).hexdigest(),
        "textEncoder": {"file": encoder.file["path"], "sha256": encoder.file["sha256"], "output": encoder.output},
        "generatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--models", default="", help="comma list; default = all in models.json")
    args = parser.parse_args()
    manifest = json.loads(MODELS_JSON.read_text(encoding="utf-8"))
    src = json.loads(PROMPTS_SRC.read_text(encoding="utf-8"))
    wanted = {m for m in args.models.split(",") if m}
    PROMPTS_DIR.mkdir(parents=True, exist_ok=True)
    for model in manifest["embeddingModels"]:
        if wanted and model["id"] not in wanted:
            continue
        out = PROMPTS_DIR / f"{model['id']}.json"
        out.write_text(json.dumps(build(model, src)) + "\n", encoding="utf-8")
        print(f"   wrote {out.relative_to(REPO_ROOT)} ({out.stat().st_size / 1024:.0f} KB)")


if __name__ == "__main__":
    main()
