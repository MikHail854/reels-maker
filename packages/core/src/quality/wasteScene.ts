import refs from './sceneReferences.json' with { type: 'json' };

// Unit vectors from tools/ml/build_scene_filter.py, in the shipped CLIP B/32 space.
function cosine(embedding: Float32Array, ref: number[]) {
  let dot = 0;
  for (let i = 0; i < ref.length; i++) dot += ref[i]! * embedding[i]!;
  return dot;
}
export function isWasteScene(embedding: Float32Array | null): boolean {
  if (!embedding || embedding.length !== refs.trash.length) return false;
  const similarity = (ref: number[]) => cosine(embedding, ref);
  const waste = Math.max(similarity(refs.trash), similarity(refs.debris));
  // Require both a strong match and a clear lead over plausible travel scenes.
  if (waste < 0.23) return false;
  const travel = Math.max(
    similarity(refs.heritage),
    similarity(refs.street),
    similarity(refs.nature),
    similarity(refs.travel),
  );
  return waste - travel >= 0.035;
}

// Experimental CLIP margins. A comparable scenic match cancels the penalty.
export function snapshotFactor(embedding: Float32Array | null, aesthetic: number | null): number {
  if (!embedding || embedding.length !== refs.sign.length) return 1;
  const ordinary = Math.max(cosine(embedding, refs.sign), cosine(embedding, refs.windshield));
  if (ordinary < 0.25) return 1;
  const scenic = Math.max(
    ...[
      refs.neon,
      refs.character,
      refs.art,
      refs.street,
      refs.travel,
      refs.heritage,
      refs.nature,
    ].map((r) => cosine(embedding, r)),
  );
  const confidence = Math.min(1, Math.max(0, (ordinary - scenic - 0.01) / 0.012));
  const relief = Math.max(0, ((aesthetic ?? 0) - 0.75) * 2);
  return 1 - 0.6 * confidence * (1 - relief);
}
