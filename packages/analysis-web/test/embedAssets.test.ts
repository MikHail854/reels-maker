import { isAppError, SUBJECT_LABELS } from '@trip-pack/core';
import { describe, expect, it } from 'vitest';

import { type MlAssetsInput, parseMlAssets } from '../src/embedding/assets';
import { CLIP_B32_INT8 } from '../src/models';
import { shippedAssets } from './mlHelpers';

type Json = Record<string, unknown>;

function withPatch(key: keyof MlAssetsInput, patch: (j: Json) => void): MlAssetsInput {
  const assets = structuredClone(shippedAssets());
  patch(assets[key] as Json);
  return assets;
}

function failure(input: MlAssetsInput): unknown {
  try {
    parseMlAssets(input, CLIP_B32_INT8);
  } catch (error) {
    return error;
  }
  return null;
}

describe('parseMlAssets', () => {
  it('parses the shipped assets for the shipped model', () => {
    const a = parseMlAssets(shippedAssets(), CLIP_B32_INT8);

    expect(a.prompts.labels).toEqual(['travel', 'screenshot', 'document', 'accidental']);
    expect(a.prompts.logitScale).toBe(100); // prd 3.3
    expect(a.prompts.centroids.length).toBe(4 * 512);
    expect(a.prompts.subjects.labels).toEqual([...SUBJECT_LABELS]); // prd 3.15.1
    expect(a.prompts.subjects.centroids.length).toBe(SUBJECT_LABELS.length * 512);
    expect(a.prompts.subjects.logitScale).toBe(100);
    expect(a.aestheticHead.weights.length).toBe(512);
    expect(a.probes.size).toBe(5);
  });

  it('parses the aesthetic prompt sets with the good prompts first', () => {
    // prd 3.16.4: 4 good + 4 bad prompts, logit scale 100
    const a = parseMlAssets(shippedAssets(), CLIP_B32_INT8).prompts.aesthetic;

    expect(a.goodCount).toBe(4);
    expect(a.badCount).toBe(4);
    expect(a.logitScale).toBe(100);
    expect(a.vectors.length).toBe(8 * 512);
  });

  it.each<[string, keyof MlAssetsInput, (j: Json) => void]>([
    [
      'a label is missing (prd 3.3: all four stay)',
      'prompts',
      (j) => {
        j.labels = ['travel', 'screenshot', 'document'];
      },
    ],
    [
      'a label is duplicated',
      'prompts',
      (j) => {
        j.labels = ['travel', 'travel', 'document', 'accidental'];
      },
    ],
    [
      'the logit scale is not 100 (prd 3.3)',
      'prompts',
      (j) => {
        j.logitScale = 50;
      },
    ],
    [
      'the prompts are for another model',
      'prompts',
      (j) => {
        j.modelId = 'siglip-b16-224';
      },
    ],
    [
      'a label vector has the wrong size',
      'prompts',
      (j) => {
        (j.labelEmbeddings as Json).document = [1, 2, 3];
      },
    ],
    [
      'subjectLabels are missing (prd 3.15.1)',
      'prompts',
      (j) => {
        delete j.subjectLabels;
      },
    ],
    [
      'a subject label is missing (prd 3.15.1)',
      'prompts',
      (j) => {
        j.subjectLabels = (j.subjectLabels as string[]).slice(1);
      },
    ],
    [
      'the subject labels are reordered (prd 3.15.1)',
      'prompts',
      (j) => {
        j.subjectLabels = [...(j.subjectLabels as string[])].reverse();
      },
    ],
    [
      'a subject label is unknown (prd 3.15.1)',
      'prompts',
      (j) => {
        (j.subjectLabels as string[])[0] = 'selfie';
      },
    ],
    [
      'a subject vector is missing (prd 3.15.1)',
      'prompts',
      (j) => {
        delete (j.subjectEmbeddings as Json).food;
      },
    ],
    [
      'a subject vector has the wrong size (prd 3.15.1)',
      'prompts',
      (j) => {
        (j.subjectEmbeddings as Json).food = [1, 2, 3];
      },
    ],
    [
      'the aesthetic prompts are missing (prd 3.16.4)',
      'prompts',
      (j) => {
        delete j.aestheticEmbeddings;
      },
    ],
    [
      'the bad aesthetic set is empty (prd 3.16.4)',
      'prompts',
      (j) => {
        (j.aestheticEmbeddings as Json).bad = [];
        (j.aestheticPrompts as Json).bad = [];
      },
    ],
    [
      'an aesthetic prompt has no embedding (prd 3.16.4)',
      'prompts',
      (j) => {
        ((j.aestheticEmbeddings as Json).good as unknown[]).pop();
      },
    ],
    [
      'an aesthetic vector has the wrong size (prd 3.16.4)',
      'prompts',
      (j) => {
        ((j.aestheticEmbeddings as Json).good as unknown[])[0] = [1, 2, 3];
      },
    ],
    [
      'the aesthetic head has the wrong size',
      'aestheticHead',
      (j) => {
        j.weights = [1, 2];
      },
    ],
    [
      'the self-check is for another model file',
      'selfCheck',
      (j) => {
        j.visionSha256 = '0'.repeat(64);
      },
    ],
    [
      'a self-check probe is missing',
      'selfCheck',
      (j) => {
        delete (j.probes as Json).page;
      },
    ],
    [
      'the aesthetic head does not expect normalized input',
      'aestheticHead',
      (j) => {
        j.normalizeInput = false;
      },
    ],
    [
      'the aesthetic head has no bias',
      'aestheticHead',
      (j) => {
        delete j.bias;
      },
    ],
  ])('rejects with E_MODEL_LOAD_FAILED when %s', (_, key, patch) => {
    const error = failure(withPatch(key, patch));

    expect(isAppError(error) && error.code).toBe('E_MODEL_LOAD_FAILED');
    expect(isAppError(error) && error.details?.reason).toBe('invalid-asset');
  });
});
