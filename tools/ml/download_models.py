"""Download candidate models for the T3 ML spike into spikes/ml/public/models/ (git-ignored).

Offline tooling only: the browser page never fetches anything from a third-party origin.
Writes committed metadata (source URL, revision, sha256, size, license) to spikes/ml/models.json.

Usage (from the repo root, venv active):
    python tools/ml/download_models.py                       # all candidates, int8 vision + fp32 text
    python tools/ml/download_models.py --vision quantized,fp16  # also fp16 vision (for WebGPU)
    python tools/ml/download_models.py --models clip-b32-openai --skip-faces
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import pickle
import shutil
import struct
import sys
import urllib.error
import urllib.request
import zipfile
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))  # works with `python -I`

from registry import (  # noqa: E402
    AESTHETIC_HEADS,
    EMBEDDING_MODELS,
    EXPECTED_SHA256,
    FACE_MODELS,
    HEADS_DIR,
    HF,
    MODELS_DIR,
    MODELS_JSON,
    REJECTED_MODELS,
    REPO_ROOT,
)

CACHE_DIR = Path(__file__).resolve().parent / "out" / "cache"  # git-ignored
USER_AGENT = "trip-pack-tools/0.1"


def sha256_of(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


class _NoDowngradeRedirect(urllib.request.HTTPRedirectHandler):
    """Follows redirects (HF → CDN) but refuses anything that is not HTTPS."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: ANN001, ANN201, PLR0913
        if not newurl.lower().startswith("https://"):
            raise urllib.error.URLError(f"refusing non-HTTPS redirect to {newurl}")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


_OPENER = urllib.request.build_opener(_NoDowngradeRedirect)


def verify(url: str, path: Path) -> None:
    """Checks the pinned sha256 (registry.EXPECTED_SHA256); deletes the file and fails on mismatch."""
    expected = EXPECTED_SHA256.get(url)
    if expected is None:
        print(f"  WARNING no pinned sha256 for {url}")
        return
    actual = sha256_of(path)
    if actual != expected:
        path.unlink(missing_ok=True)
        raise SystemExit(f"sha256 mismatch for {url}: got {actual}, expected {expected}; file deleted")


def download(url: str, dest: Path, attempts: int = 5) -> Path:
    """Streams `url` to `dest` (HTTPS only, resumable via HTTP Range) and verifies the pinned sha256,
    also when `dest` already exists."""
    if not url.lower().startswith("https://"):
        raise SystemExit(f"refusing non-HTTPS url {url}")
    if dest.exists() and dest.stat().st_size > 0:
        verify(url, dest)
        print(f"  cached  {dest.relative_to(REPO_ROOT)} (sha256 ok)")
        return dest
    dest.parent.mkdir(parents=True, exist_ok=True)
    part = dest.with_suffix(dest.suffix + ".part")
    for attempt in range(1, attempts + 1):
        offset = part.stat().st_size if part.exists() else 0
        headers = {"User-Agent": USER_AGENT, **({"Range": f"bytes={offset}-"} if offset else {})}
        try:
            with _OPENER.open(urllib.request.Request(url, headers=headers), timeout=30) as response:
                resumed = response.status == 206
                total = int(response.headers.get("Content-Length") or 0) + (offset if resumed else 0)
                done = offset if resumed else 0
                with part.open("ab" if resumed else "wb") as out:
                    while chunk := response.read(1 << 20):
                        out.write(chunk)
                        done += len(chunk)
                        if total:
                            sys.stdout.write(f"\r  fetch   {dest.name}: {done / 1e6:7.1f} / {total / 1e6:.1f} MB")
                            sys.stdout.flush()
            sys.stdout.write("\n")
            part.replace(dest)
            verify(url, dest)
            return dest
        except (OSError, TimeoutError) as err:  # urllib errors subclass OSError
            print(f"\n  retry   {dest.name} ({attempt}/{attempts}): {err}")
    raise SystemExit(f"download failed: {url}")


def file_record(path: Path, source: str, revision: str | None) -> dict:
    return {
        "path": path.relative_to(MODELS_DIR.parent).as_posix(),  # relative to spikes/ml/public
        "source": source,
        "revision": revision,
        "sizeBytes": path.stat().st_size,
        "sha256": sha256_of(path),
    }


def hf_url(repo: str, revision: str, path: str) -> str:
    return f"{HF}/{repo}/resolve/{revision}/{path}"


def split_combined(combined: Path, vision_out: Path | None, text_out: Path | None) -> None:
    """Extract the vision (pixel_values → image_embeds) and text (input_ids → text_embeds) subgraphs."""
    import onnx  # noqa: PLC0415 (heavy import only when needed)
    from onnx.utils import extract_model  # noqa: PLC0415

    model = onnx.load(str(combined), load_external_data=False)
    inputs = [i.name for i in model.graph.input]
    outputs = [o.name for o in model.graph.output]
    print(f"  split   {combined.name}: inputs={inputs} outputs={outputs}")
    if vision_out is not None and not vision_out.exists():
        extract_model(str(combined), str(vision_out), ["pixel_values"], ["image_embeds"])
    if text_out is not None and not text_out.exists():
        text_inputs = [name for name in ("input_ids", "attention_mask") if name in inputs]
        extract_model(str(combined), str(text_out), text_inputs, ["text_embeds"])


def requantize_vision(entry: dict, model_dir: Path) -> dict:
    """Dynamic int8 (MatMul only, QUInt8 weights) of the fp32 vision graph.

    The upstream int8 export quantizes the patch-embedding Conv into ConvInteger(int8), for which
    ONNX Runtime has no CPU/WASM kernel; the Xenova exports avoid Conv for the same reason.
    """
    from onnxruntime.quantization import QuantType, quantize_dynamic  # noqa: PLC0415

    src = hf_url(entry["repo"], entry["revision"], entry["combined"]["fp32"])
    combined = download(src, CACHE_DIR / entry["id"] / "combined.fp32.onnx")
    vision_fp32 = CACHE_DIR / entry["id"] / "vision.fp32.onnx"
    split_combined(combined, vision_fp32, None)
    out = model_dir / "vision.quantized.onnx"
    marker = CACHE_DIR / entry["id"] / "vision.quantized.requantized"
    if not marker.exists():
        out.unlink(missing_ok=True)
        quantize_dynamic(str(vision_fp32), str(out), op_types_to_quantize=["MatMul"], weight_type=QuantType.QUInt8)
        marker.write_text("ok", encoding="utf-8")
    return {**file_record(out, src, entry["revision"]), "derivedBy": "extract_model + quantize_dynamic(MatMul, QUInt8)"}


def fetch_embedding_model(entry: dict, vision_variants: list[str], text_variant: str) -> dict:
    model_dir = MODELS_DIR / entry["id"]
    repo, rev = entry["repo"], entry["revision"]
    files: dict[str, dict] = {}
    print(f"[{entry['id']}] {repo}@{rev[:10]}")

    tok = download(hf_url(repo, rev, entry["tokenizer"]), model_dir / "tokenizer.json")
    files["tokenizer"] = file_record(tok, hf_url(repo, rev, entry["tokenizer"]), rev)

    if "combined" in entry:
        if entry.get("requantize") and "quantized" in vision_variants:
            files["vision.quantized"] = requantize_vision(entry, model_dir)
            vision_variants = [v for v in vision_variants if v != "quantized"]
        for variant in sorted(set(vision_variants + [text_variant])):
            src = hf_url(repo, rev, entry["combined"][variant])
            combined = download(src, CACHE_DIR / entry["id"] / f"combined.{variant}.onnx")
            vision = model_dir / f"vision.{variant}.onnx" if variant in vision_variants else None
            text = model_dir / f"text.{variant}.onnx" if variant == text_variant else None
            split_combined(combined, vision, text)
            if vision is not None:
                files[f"vision.{variant}"] = {**file_record(vision, src, rev), "derivedBy": "onnx.utils.extract_model"}
            if text is not None:
                files[f"text.{variant}"] = {**file_record(text, src, rev), "derivedBy": "onnx.utils.extract_model"}
    else:
        for variant in vision_variants:
            src = hf_url(repo, rev, entry["vision"][variant])
            files[f"vision.{variant}"] = file_record(download(src, model_dir / f"vision.{variant}.onnx"), src, rev)
        src = hf_url(repo, rev, entry["text"][text_variant])
        files[f"text.{text_variant}"] = file_record(download(src, model_dir / f"text.{text_variant}.onnx"), src, rev)

    return {
        "id": entry["id"],
        "title": entry["title"],
        "repo": repo,
        "revision": rev,
        "upstream": entry["upstream"],
        "embeddingDim": entry["embeddingDim"],
        "preprocess": entry["preprocess"],
        "textConfig": entry["textConfig"],
        "license": entry["license"],
        "aestheticHead": entry["aestheticHead"],
        "files": files,
    }


class _TorchStateDictUnpickler(pickle.Unpickler):
    """Reads a tiny torch zip checkpoint (float32 tensors only) without importing torch."""

    def __init__(self, data: bytes, storages: dict[str, bytes]):
        super().__init__(io.BytesIO(data))
        self._storages = storages

    def find_class(self, module: str, name: str):  # noqa: ANN201
        if module == "collections" and name == "OrderedDict":
            import collections  # noqa: PLC0415

            return collections.OrderedDict
        if module == "torch._utils" and name == "_rebuild_tensor_v2":
            return self._rebuild_tensor
        if module == "torch" and name == "FloatStorage":
            return "float32"
        raise pickle.UnpicklingError(f"unsupported global {module}.{name}")

    def persistent_load(self, pid):  # noqa: ANN001, ANN201
        _kind, dtype, key, _location, _numel = pid
        if dtype != "float32":
            raise pickle.UnpicklingError(f"unsupported storage {dtype}")
        raw = self._storages[key]
        return list(struct.unpack(f"<{len(raw) // 4}f", raw))

    @staticmethod
    def _rebuild_tensor(storage, offset, size, _stride, *_rest):  # noqa: ANN001, ANN205
        count = 1
        for dim in size:
            count *= dim
        return {"shape": list(size), "values": storage[offset : offset + count]}


def read_torch_state_dict(path: Path) -> dict:
    with zipfile.ZipFile(path) as archive:
        names = archive.namelist()
        pkl = next(n for n in names if n.endswith("data.pkl"))
        prefix = pkl[: -len("data.pkl")]
        storages = {n[len(prefix) + len("data/") :]: archive.read(n) for n in names if n.startswith(prefix + "data/")}
        return _TorchStateDictUnpickler(archive.read(pkl), storages).load()


def fetch_aesthetic_head(head: dict) -> dict:
    print(f"[{head['id']}]")
    pth = download(head["url"], CACHE_DIR / "heads" / Path(head["url"]).name)
    state = read_torch_state_dict(pth)
    weight, bias = state["weight"], state["bias"]
    assert weight["shape"] == [1, head["inputDim"]], weight["shape"]
    HEADS_DIR.mkdir(parents=True, exist_ok=True)
    out = HEADS_DIR / f"{head['id']}.json"
    out.write_text(
        json.dumps(
            {
                "id": head["id"],
                "embeddingModel": head["embeddingModel"],
                "inputDim": head["inputDim"],
                "normalizeInput": True,
                "weights": [round(v, 8) for v in weight["values"]],
                "bias": round(bias["values"][0], 8),
                "source": head["url"],
                "sourceSha256": sha256_of(pth),
                "license": head["license"]["spdx"],
            }
        ),
        encoding="utf-8",
    )
    return {
        "id": head["id"],
        "title": head["title"],
        "embeddingModel": head["embeddingModel"],
        "inputDim": head["inputDim"],
        "license": head["license"],
        "source": head["url"],
        "revision": head["revision"],
        "sourceSha256": sha256_of(pth),
        "path": out.relative_to(HEADS_DIR.parent).as_posix(),
    }


def fetch_face_model(model: dict) -> dict:
    print(f"[{model['id']}]")
    path = download(model["url"], MODELS_DIR / "mediapipe" / model["file"])
    return {"id": model["id"], "license": model["license"], **file_record(path, model["url"], None)}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--models", default=",".join(m["id"] for m in EMBEDDING_MODELS))
    parser.add_argument("--vision", default="quantized", help="comma list of quantized,fp16,fp32")
    parser.add_argument("--text", default="fp32", help="text encoder variant used offline for prompts")
    parser.add_argument("--skip-faces", action="store_true")
    args = parser.parse_args()

    wanted = [m for m in args.models.split(",") if m]
    vision_variants = [v for v in args.vision.split(",") if v]
    previous = json.loads(MODELS_JSON.read_text(encoding="utf-8")) if MODELS_JSON.exists() else {}
    known = {m["id"]: m for m in previous.get("embeddingModels", [])}

    for entry in EMBEDDING_MODELS:
        if entry["id"] in wanted:
            fetched = fetch_embedding_model(entry, vision_variants, args.text)
            old_files = known.get(entry["id"], {}).get("files", {})
            fetched["files"] = {**old_files, **fetched["files"]}
            known[entry["id"]] = fetched

    heads = [fetch_aesthetic_head(h) for h in AESTHETIC_HEADS]
    faces = previous.get("faceModels", []) if args.skip_faces else [fetch_face_model(m) for m in FACE_MODELS]

    manifest = {
        "$comment": "Generated by tools/ml/download_models.py. Metadata only; weights live in public/models/ (git-ignored).",
        "generatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "embeddingModels": [known[m["id"]] for m in EMBEDDING_MODELS if m["id"] in known],
        "rejectedModels": REJECTED_MODELS,
        "aestheticHeads": heads,
        "faceModels": faces,
    }
    MODELS_JSON.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print(f"wrote {MODELS_JSON.relative_to(REPO_ROOT)}")
    shutil.rmtree(CACHE_DIR / "tmp", ignore_errors=True)


if __name__ == "__main__":
    main()
