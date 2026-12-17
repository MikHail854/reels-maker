"""Regenerate carousel scene references with the shipped CLIP text encoder."""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from build_prompts import MODELS_JSON, REPO_ROOT, SHIPPED_MODEL, TextEncoder, encode_centroids, r6

scenes = {
    "sign": ["a quick snapshot of a commercial sign for reference", "a close up of a plain shop sign on a wall", "a photo of a business sign with lettering and arrows"],
    "windshield": ["a casual snapshot of storefronts through a dirty windshield", "a cluttered shopping strip seen from inside a car", "a snapshot of advertising signs through a bus window"],
    "neon": ["beautiful neon signs lighting up a street at night", "cinematic night street photography with glowing signs and reflections", "a colorful bustling night market"],
    "character": ["a charming vintage shop sign", "a beautifully designed traditional restaurant sign", "a picturesque cafe facade with hand painted lettering"],
    "art": ["award winning urban street photography", "a beautifully composed photograph of city architecture", "artistic street photography with dramatic lighting"],
    "trash": ["a photo of a garbage dump", "a pile of garbage bags and litter on the street", "a landfill full of waste and trash", "overflowing dumpsters surrounded by rubbish"],
    "debris": ["a photo of a demolition site covered in construction debris", "a derelict lot full of rubble and discarded junk", "a pile of broken concrete and scrap metal"],
    "heritage": ["a travel photo of ancient ruins", "historic stone architecture and castle ruins", "an archaeological site with stone walls"],
    "street": ["a travel photo of a city street", "a picturesque old town alley", "a busy outdoor market"],
    "nature": ["a scenic landscape", "a rocky beach", "a mountain trail with rocks"],
    "travel": ["a vacation photo", "a photo of friends traveling", "a photo of a tourist attraction"],
}
manifest = json.loads(MODELS_JSON.read_text(encoding="utf-8"))
model = next(m for m in manifest["embeddingModels"] if m["id"] == SHIPPED_MODEL)
_, vectors = encode_centroids(TextEncoder(model), {"scenes": scenes}, "scenes")
target = REPO_ROOT / "packages/core/src/quality/sceneReferences.json"
target.write_text(json.dumps({k: r6(v) for k, v in vectors.items()}) + "\n", encoding="utf-8")
