"""Match the user's real Instagram posts (phone screenshots) to the trip originals — offline eval tool.

Builds the "posted" golden set for selection-quality evaluation (never shipped, data stays in the
git-ignored fixtures/private/). Originals are only read.

  1. Trip photos → upright thumbnails (HEIC via the PPMs from heic_thumbs.mjs; JPG/PNG/DNG via Pillow;
     videos skipped) → OpenAI CLIP B/32 fp16 embeddings (cached in <out>/trip_embeddings.npz).
  2. Each screenshot → the post photo area is cut out of the Instagram UI → embedding.
  3. Top CLIP candidates are re-ranked by grayscale NCC of the post over sliding / scaled windows of
     the original (posts are 4:5 crops, maybe colour-graded), so near-identical burst frames separate.
  4. Writes <out>/posted_matches.json and one contact sheet per post (crop | best | runner-up).

Usage:
  node tools/ml/heic_thumbs.mjs "<trip>" "<out>/thumbs"
  tools/ml/.venv/Scripts/python -I tools/ml/match_posted.py "<trip>" "<out>" [--posted "<posts dir>"]
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import numpy as np
import onnxruntime as ort
from numpy.lib.stride_tricks import sliding_window_view
from PIL import Image, ImageDraw, ImageOps

sys.path.insert(0, str(Path(__file__).resolve().parent))
from registry import CLIP_MEAN, CLIP_STD, MODELS_DIR  # noqa: E402

VISION = MODELS_DIR / "clip-b32-openai" / "vision.fp16.onnx"
THUMB_LONG = 512
STILL_EXT = {".heic", ".jpg", ".jpeg", ".png", ".dng"}
TOP_K = 8  # CLIP candidates re-ranked by NCC
NCC_W = 48  # width of the post template for NCC, px
NCC_SCALES = (1.0, 0.92, 0.85, 0.78, 0.7, 0.62, 0.55)
AMBIGUOUS_MARGIN = 0.03  # NCC gap between best and runner-up below which a human should confirm
LOW_NCC = 0.6


def preprocess(img: Image.Image) -> np.ndarray:
    w, h = img.size
    nw, nh = (224, int(224 * h / w)) if w <= h else (int(224 * w / h), 224)
    img = img.resize((nw, nh), Image.BICUBIC)
    left, top = (nw - 224) // 2, (nh - 224) // 2
    img = img.crop((left, top, left + 224, top + 224))
    arr = np.asarray(img, dtype=np.float32) / 255.0
    arr = (arr - np.array(CLIP_MEAN, dtype=np.float32)) / np.array(CLIP_STD, dtype=np.float32)
    return arr.transpose(2, 0, 1)[None].astype(np.float32)


class Embedder:
    def __init__(self) -> None:
        self.session = ort.InferenceSession(str(VISION), providers=["CPUExecutionProvider"])

    def __call__(self, img: Image.Image) -> np.ndarray:
        emb = self.session.run(["image_embeds"], {"pixel_values": preprocess(img)})[0].reshape(-1)
        return (emb / np.linalg.norm(emb)).astype(np.float32)


def load_still(path: Path, thumbs: Path) -> Image.Image | None:
    if path.suffix.lower() == ".heic":
        ppm = thumbs / (path.name + ".ppm")
        return Image.open(ppm).convert("RGB") if ppm.exists() else None
    try:
        img = ImageOps.exif_transpose(Image.open(path))
        img.draft("RGB", (THUMB_LONG * 2, THUMB_LONG * 2))
        img = img.convert("RGB")
        img.thumbnail((THUMB_LONG, THUMB_LONG), Image.LANCZOS)
        return img
    except Exception as err:  # noqa: BLE001 — e.g. a DNG Pillow cannot read; reported, skipped
        print(f"  skip {path.name}: {str(err)[:80]}")
        return None


def trip_embeddings(trip: Path, out: Path, embed: Embedder) -> tuple[list[str], np.ndarray, dict[str, Image.Image]]:
    cache = out / "trip_embeddings.npz"
    files = sorted(p for p in trip.iterdir() if p.is_file() and p.suffix.lower() in STILL_EXT)
    images: dict[str, Image.Image] = {}
    for p in files:
        img = load_still(p, out / "thumbs")
        if img is not None:
            images[p.name] = img
    names = sorted(images)
    if cache.exists():
        z = np.load(cache, allow_pickle=False)
        if list(z["names"]) == names:
            return names, z["emb"], images
    print(f"embedding {len(names)} trip photos (of {len(files)} stills)…")
    emb = np.stack([embed(images[n]) for n in names])
    np.savez(cache, names=np.array(names), emb=emb)
    return names, emb, images


def crop_post(shot: Image.Image) -> Image.Image:
    """Cut the post photo out of an Instagram post screenshot: the longest run of rows that differ
    from the UI background (sampled just above the photo area)."""
    arr = np.asarray(shot.convert("RGB"), dtype=np.int16)
    h = arr.shape[0]
    bg = np.median(arr[int(h * 0.165) : int(h * 0.172)].reshape(-1, 3), axis=0)
    differs = (np.abs(arr - bg).max(axis=2) > 18).mean(axis=1) > 0.35
    best, start, run = (0, 0), None, 0
    for y in range(int(h * 0.15), int(h * 0.92)):
        if differs[y]:
            start = y if start is None else start
            if y - start + 1 > best[1] - best[0]:
                best = (start, y + 1)
        else:
            start = None
    top, bottom = best
    w = arr.shape[1]
    if bottom - top < w * 0.5:  # detection failed → fall back to the 4:5 slot of this layout
        top = int(h * 0.1785)
        bottom = top + int(w * 1.25)
    elif bottom - top < w * 1.24:
        # A dark photo bottom merges with the dark UI; the trip posts are all 4:5, so snap to it
        # (a real 1:1 post would be over-cut by a UI strip, which NCC tolerates).
        bottom = min(h, top + round(w * 1.25))
    return shot.crop((0, top, arr.shape[1], bottom)).convert("RGB")


def gray(img: Image.Image, w: int, h: int) -> np.ndarray:
    return np.asarray(img.convert("L").resize((w, h), Image.BILINEAR), dtype=np.float32)


def ncc_best(post: Image.Image, orig: Image.Image) -> float:
    """Max normalized cross-correlation of the post over scaled windows of the original with the post's aspect."""
    pa = post.height / post.width
    ph = max(8, round(NCC_W * pa))
    t = gray(post, NCC_W, ph)
    t = (t - t.mean()) / (t.std() + 1e-6)
    ow, oh = orig.size
    best = -1.0
    for f in NCC_SCALES:
        win_w = min(ow, oh / pa) * f  # window of the post's aspect inside the original
        scale = NCC_W / win_w
        sw, sh = max(NCC_W, round(ow * scale)), max(ph, round(oh * scale))
        o = gray(orig, sw, sh)
        win = sliding_window_view(o, (ph, NCC_W))
        mu = win.mean(axis=(2, 3), keepdims=True)
        sd = win.std(axis=(2, 3), keepdims=True) + 1e-6
        score = (((win - mu) / sd) * t).mean(axis=(2, 3))
        best = max(best, float(score.max()))
    return best


def sheet(rows: list[tuple[Image.Image, Image.Image | None, Image.Image | None, str]], path: Path) -> None:
    cell = 260
    canvas = Image.new("RGB", (cell * 3, (cell + 22) * len(rows)), (24, 24, 24))
    draw = ImageDraw.Draw(canvas)
    for i, (a, b, c, label) in enumerate(rows):
        y = i * (cell + 22)
        for j, im in enumerate((a, b, c)):
            if im is None:
                continue
            t = im.copy()
            t.thumbnail((cell - 6, cell - 6))
            canvas.paste(t, (j * cell + 3, y + 3))
        draw.text((4, y + cell + 4), label, fill=(240, 240, 240))
    canvas.save(path)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("trip", type=Path)
    ap.add_argument("out", type=Path)
    ap.add_argument("--posted", type=Path, default=None, help="folder of post folders (default: <trip>/posted)")
    args = ap.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    embed = Embedder()
    names, emb, images = trip_embeddings(args.trip, args.out, embed)
    print(f"{len(names)} trip photos embedded")

    result: dict = {"trip": args.trip.name, "tripPhotos": len(names), "posts": []}
    posted = args.posted if args.posted is not None else args.trip / "posted"
    for post_dir in sorted(p for p in posted.iterdir() if p.is_dir()):
        slides, rows = [], []
        for shot_path in sorted(post_dir.iterdir()):
            if shot_path.suffix.lower() not in {".jpg", ".jpeg", ".png"}:
                continue
            crop = crop_post(Image.open(shot_path))
            cos = emb @ embed(crop)
            cand = np.argsort(-cos)[:TOP_K]
            ranked = sorted(((ncc_best(crop, images[names[i]]), float(cos[i]), names[i]) for i in cand), reverse=True)
            (n1, c1, f1), (n2, _, f2) = ranked[0], ranked[1]
            flags = []
            if n1 - n2 < AMBIGUOUS_MARGIN:
                flags.append("ambiguous")
            if n1 < LOW_NCC:
                flags.append("low-confidence")
            slides.append({
                "screenshot": shot_path.name, "file": f1, "ncc": round(n1, 3), "clipCos": round(c1, 3),
                "runnerUp": f2, "runnerUpNcc": round(n2, 3), "flags": flags,
            })
            rows.append((crop, images[f1], images[f2], f"{shot_path.name} -> {f1} ncc {n1:.2f} | 2nd {f2} {n2:.2f} {' '.join(flags)}"))
            print(f"  {post_dir.name}/{shot_path.name}: {f1} ncc={n1:.3f} cos={c1:.3f} 2nd={f2} {n2:.3f} {' '.join(flags)}")
        sheet(rows, args.out / f"sheet_{post_dir.name}.png")
        result["posts"].append({"name": post_dir.name, "slides": slides})
    (args.out / "posted_matches.json").write_text(json.dumps(result, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"wrote {args.out / 'posted_matches.json'}")


if __name__ == "__main__":
    main()
