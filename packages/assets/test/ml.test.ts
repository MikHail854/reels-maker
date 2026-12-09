/// <reference types="node" />
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { CAPTION_SCENES } from '../src/captions';
import { ML_ASSET_FILES } from '../src/ml';
import { loadScenesAsset, parseScenesAsset } from '../src/scenes';

const ML_DIR = new URL('../ml/', import.meta.url);
const EMBEDDING_DIM = 512; // OpenAI CLIP ViT-B/32
const LOGIT_SCALE = 100; // prd 3.3

function json(file: string): Record<string, unknown> {
  return JSON.parse(readFileSync(new URL(file, ML_DIR), 'utf8')) as Record<string, unknown>;
}

function norm(v: readonly number[]): number {
  return Math.sqrt(v.reduce((s, x) => s + x * x, 0));
}

describe('ML assets', () => {
  it.each(ML_ASSET_FILES)('records the sha256 of %s in models.md', (file) => {
    const sha = createHash('sha256')
      .update(readFileSync(new URL(file, ML_DIR)))
      .digest('hex');
    const row = readFileSync(new URL('models.md', ML_DIR), 'utf8')
      .split('\n')
      .find((line) => line.startsWith(`| \`${file}\``));

    expect(row).toContain(sha);
  });

  it('keeps all four zero-shot labels with unit-length centroids and logit scale 100', () => {
    // prd 3.3
    const p = json('prompts.json');
    const embeddings = p.labelEmbeddings as Record<string, number[]>;

    expect(p.labels).toEqual(['travel', 'screenshot', 'document', 'accidental']);
    expect(p.logitScale).toBe(LOGIT_SCALE);
    for (const label of p.labels as string[]) {
      expect(embeddings[label]).toHaveLength(EMBEDDING_DIM);
      expect(norm(embeddings[label] ?? [])).toBeCloseTo(1, 4);
    }
  });

  it('ships the eight subject labels in order with unit-length centroids', () => {
    // prd 3.15.1
    const p = json('prompts.json');
    const embeddings = p.subjectEmbeddings as Record<string, number[]>;

    expect(p.subjectLabels).toEqual([
      'people',
      'landscape',
      'city',
      'food',
      'interior',
      'utility',
      'nightlife',
      'animal',
    ]);
    for (const label of p.subjectLabels as string[]) {
      expect(embeddings[label]).toHaveLength(EMBEDDING_DIM);
      expect(norm(embeddings[label] ?? [])).toBeCloseTo(1, 4);
    }
  });

  it('ships the eight caption scene labels in scenes.json with unit-length centroids', () => {
    // prd 3.22.8.4
    const s = parseScenesAsset(json('scenes.json'));

    expect(s.sceneLabels).toEqual([...CAPTION_SCENES]);
    expect(s.logitScale).toBe(LOGIT_SCALE);
    expect(s.embeddingDim).toBe(EMBEDDING_DIM);
    for (const label of CAPTION_SCENES) {
      expect(norm(s.sceneEmbeddings[label])).toBeCloseTo(1, 4);
    }
  });

  it('binds scenes.json to the sha256 of its prompt source', () => {
    const src = readFileSync(new URL('../../../tools/ml/scenes_src.json', import.meta.url));

    expect(parseScenesAsset(json('scenes.json')).sha256).toBe(
      createHash('sha256').update(src).digest('hex'),
    );
  });

  it('keeps the scene set out of prompts.json so the model identity is unchanged', () => {
    expect(json('prompts.json')).not.toHaveProperty('sceneLabels');
  });

  it('rejects a scene matrix with a missing label', () => {
    const s = json('scenes.json');
    const broken = { ...s, sceneLabels: (s.sceneLabels as string[]).slice(1) };

    expect(() => parseScenesAsset(broken)).toThrow();
  });

  it('loads the same scene matrix lazily', async () => {
    expect(await loadScenesAsset()).toEqual(parseScenesAsset(json('scenes.json')));
  });

  it('ships the prd aesthetic prompt sets with one unit-length vector per prompt', () => {
    // prd 3.16.4
    const p = json('prompts.json');
    const prompts = p.aestheticPrompts as Record<string, string[]>;
    const embeddings = p.aestheticEmbeddings as Record<string, number[][]>;

    expect(prompts).toEqual({
      good: [
        'a stunning professional travel photograph',
        'a beautiful well-composed photo',
        'an award-winning landscape photo',
        'a flattering portrait photo',
      ],
      bad: [
        'an awkward unflattering snapshot',
        'a boring cluttered photo',
        'a badly framed amateur photo',
        'an accidental photo',
      ],
    });
    for (const group of ['good', 'bad']) {
      expect(embeddings[group]).toHaveLength(4);
      for (const v of embeddings[group] ?? []) {
        expect(v).toHaveLength(EMBEDDING_DIM);
        expect(norm(v)).toBeCloseTo(1, 4);
      }
    }
  });

  it('ships a 512-weight aesthetic head for the same model', () => {
    // prd 3.5
    const h = json('aesthetic-head.json');

    expect(h.embeddingModel).toBe('clip-b32-openai');
    expect(h.weights).toHaveLength(EMBEDDING_DIM);
    expect(typeof h.bias).toBe('number');
  });

  it('ships five unit-length self-check probes bound to the int8 model file', () => {
    const s = json('selfcheck.json');
    const probes = s.probes as Record<string, number[]>;

    expect(s.visionSha256).toBe('583fd1110a514667812fee7d684952aaf82a99b959760c8d7dca7e0ab9839299');
    expect(Object.keys(probes)).toEqual(['gradient', 'checker', 'stripes', 'dark', 'page']);
    for (const v of Object.values(probes)) expect(norm(v)).toBeCloseTo(1, 4);
  });
});
