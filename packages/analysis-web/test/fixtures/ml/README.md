# Embedding test fixtures (task T13)

Own work, CC0-1.0: synthetic images (noise, a phone-UI mock, a receipt mock, a flat landscape and a shifted,
brighter copy of it), drawn with Pillow and downscaled to tier-1 size (≤ 256 px long side, prd 3.2.1).
No photos of people or places, nothing from `fixtures/private/`.

`reference.json` holds the Python reference (ONNX Runtime CPU, exact HF preprocessing) for the int8 and fp16
OpenAI CLIP B/32 vision graphs: embedding, zero-shot (`packages/assets/ml/prompts.json`) and the raw aesthetic
head score. Regenerate both with:

```
tools/ml/.venv/Scripts/python -I tools/ml/reference_check.py --fixtures
```
