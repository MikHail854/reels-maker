import type * as Assets from '@trip-pack/assets';
import {
  CAPTION_SCENES,
  type CaptionBank,
  loadCaptionBankRu,
  loadScenesAsset,
  type ScenesAsset,
} from '@trip-pack/assets';
import {
  CAPTION_SCENE_LABELS,
  EMPTY_PLAN_OVERRIDES,
  planCaptionText,
  type PlanOverrides,
} from '@trip-pack/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { may, planOf } from '../review/testPlan';
import { type CaptionSource, loadCaptionAssets, sceneModelOf, tripCaptions } from './captions';

vi.mock('@trip-pack/assets', async (importOriginal) => {
  const actual = await importOriginal<typeof Assets>();
  return { ...actual, loadCaptionBankRu: vi.fn(), loadScenesAsset: vi.fn() };
});

afterEach(() => {
  vi.mocked(loadCaptionBankRu).mockReset();
  vi.mocked(loadScenesAsset).mockReset();
});

/** Scene asset whose `sceneEmbeddings` are listed in reverse label order; row = [label index]. */
function scenesAsset(): ScenesAsset {
  const entries = [...CAPTION_SCENES]
    .reverse()
    .map((label) => [label, [CAPTION_SCENES.indexOf(label)]]);
  return {
    modelId: 'clip',
    embeddingDim: 1,
    logitScale: 42,
    version: 1,
    sceneLabels: CAPTION_SCENES,
    sceneEmbeddings: Object.fromEntries(entries) as ScenesAsset['sceneEmbeddings'],
    sha256: '0'.repeat(64),
  } as ScenesAsset;
}

/** Chapter templates of scene/dayPart `any`, each valid under the style rules (prd 3.22.8.2). */
function bankOf(n: number): CaptionBank {
  return {
    version: 1,
    templates: Array.from({ length: n }, (_, i) => ({
      id: `t${String(i)}`,
      text: `Тихая прогулка по набережной и долгий закат номер ${String(i)} 🌅`,
      kind: 'chapter' as const,
      scene: 'any' as const,
      dayPart: 'any' as const,
      needs: [],
      people: false,
    })),
  };
}

function source(overrides: PlanOverrides = EMPTY_PLAN_OVERRIDES): CaptionSource {
  return {
    plan: planOf([
      { id: 'a', dateFrom: may(1, 9) },
      { id: 'b', dateFrom: may(2, 9) },
      { id: 'c', dateFrom: may(3, 9) },
    ]),
    overrides,
    items: new Map(),
    offsetResolver: () => 0,
  };
}

describe('sceneModelOf', () => {
  // prd 3.22.8.4: rows follow CAPTION_SCENE_LABELS, not the JSON key order
  it('orders the embedding rows by the core scene labels when the asset lists them otherwise', () => {
    const model = sceneModelOf(scenesAsset());

    expect(model.labels).toEqual(CAPTION_SCENE_LABELS);
    expect(model.embeddings).toEqual(
      CAPTION_SCENE_LABELS.map((label) => [CAPTION_SCENES.indexOf(label)]),
    );
  });

  it('keeps the asset logit scale', () => {
    expect(sceneModelOf(scenesAsset()).logitScale).toBe(42);
  });
});

describe('loadCaptionAssets', () => {
  // prd 3.22.8.4: no scene matrix → scene `any`, captions still generated
  it('degrades to a null scene model when the scene matrix fails to load', async () => {
    const bank = bankOf(1);
    vi.mocked(loadCaptionBankRu).mockResolvedValue(bank);
    vi.mocked(loadScenesAsset).mockRejectedValue(new Error('chunk load failed'));

    const assets = await loadCaptionAssets();

    expect(assets).toEqual({ bank, sceneModel: null });
  });

  it('rejects when the phrase bank fails to load', async () => {
    const failure = new Error('chunk load failed');
    vi.mocked(loadCaptionBankRu).mockRejectedValue(failure);
    vi.mocked(loadScenesAsset).mockResolvedValue(scenesAsset());

    await expect(loadCaptionAssets()).rejects.toBe(failure);
  });

  it('returns the bank and the scene model when both load', async () => {
    const bank = bankOf(1);
    vi.mocked(loadCaptionBankRu).mockResolvedValue(bank);
    vi.mocked(loadScenesAsset).mockResolvedValue(scenesAsset());

    const assets = await loadCaptionAssets();

    expect(assets.bank).toBe(bank);
    expect(assets.sceneModel?.logitScale).toBe(42);
  });
});

describe('tripCaptions', () => {
  const assets = { bank: bankOf(5), sceneModel: null };

  it('has no caption for a key without a carousel', () => {
    const captions = tripCaptions(source(), assets);

    expect(planCaptionText(captions, 'missing')).toBeNull();
  });

  // prd 3.22.8.7.2: no template is the default of two carousels while others remain
  it('gives every carousel a different default caption when the bank has enough templates', () => {
    const captions = tripCaptions(source(), assets);

    const texts = captions.entries.map((e) => e.text);
    expect(captions.entries.map((e) => e.key)).toEqual(['a', 'b', 'c']);
    expect(new Set(texts).size).toBe(3);
  });

  // prd 3.22.8.1: the user's text is displayed instead of the generated caption
  it('shows the user text when the override has one', () => {
    const overrides: PlanOverrides = {
      ...EMPTY_PLAN_OVERRIDES,
      carousels: { b: { caption: { text: 'Своя подпись', variant: 3 } } },
    };

    const captions = tripCaptions(source(overrides), assets);

    expect(captions.byKey.get('b')).toMatchObject({ text: 'Своя подпись', edited: true });
  });

  // prd 3.22.8.1, 3.22.8.7.2: «Другой вариант» continues the cycle from the plan default
  it('shows the next candidate of the cycle when the variant is 1', () => {
    const base = tripCaptions(source(), assets).byKey.get('b');
    const overrides: PlanOverrides = {
      ...EMPTY_PLAN_OVERRIDES,
      carousels: { b: { caption: { variant: 1 } } },
    };

    const next = tripCaptions(source(overrides), assets).byKey.get('b');

    expect(base).toBeDefined();
    expect(next?.edited).toBe(false);
    expect(next?.text).toBe(base?.cycle[((base?.defaultIndex ?? 0) + 1) % 5]?.text);
    expect(next?.text).not.toBe(base?.text);
  });
});
