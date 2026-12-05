import { describe, expect, it, vi } from 'vitest';

import { type LutFetch, createLutLoader } from '../src/lutLoader';
import type { LutUrls } from '../src/protocol';
import { rejection } from './helpers';

const BASE = 'https://app.example/assets/renderer.worker.js';

function urls(warm: string): LutUrls {
  return { warm, cinematic: '/luts/cinematic.cube', film: '/luts/film.cube' };
}

function fetchReturning(response: () => Response) {
  return vi.fn<LutFetch>(() => Promise.resolve(response()));
}

describe('createLutLoader', () => {
  it('returns the LUT text when the URL is relative to the app origin', async () => {
    const fetchFn = fetchReturning(() => new Response('LUT_3D_SIZE 2'));
    const load = createLutLoader(urls('/luts/warm.cube'), fetchFn, BASE);

    const text = await load('warm');

    expect(text).toBe('LUT_3D_SIZE 2');
    expect(fetchFn).toHaveBeenCalledWith(new URL('https://app.example/luts/warm.cube'));
  });

  it('rejects with E_INTERNAL carrying the HTTP status when the response is not ok', async () => {
    // prd §4: an asset download failure is an internal error (LUTs ship with the app)
    const fetchFn = fetchReturning(() => new Response('missing', { status: 404 }));
    const load = createLutLoader(urls('/luts/warm.cube'), fetchFn, BASE);

    const error = await rejection(load('warm'));

    expect(error.code).toBe('E_INTERNAL');
    expect(error.details).toEqual({ lutId: 'warm', status: 404 });
  });

  it('rejects with E_INTERNAL without fetching when the URL is cross-origin', async () => {
    // prd §4 / COEP: LUTs come from the app origin only
    const fetchFn = fetchReturning(() => new Response(''));
    const load = createLutLoader(urls('https://cdn.example/warm.cube'), fetchFn, BASE);

    const error = await rejection(load('warm'));

    expect(error.code).toBe('E_INTERNAL');
    expect(error.details).toEqual({ lutId: 'warm', origin: 'https://cdn.example' });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('fetches a blob: URL when it was created by the app origin', async () => {
    const fetchFn = fetchReturning(() => new Response('LUT_3D_SIZE 2'));
    const blobUrl = 'blob:https://app.example/3f1c2a6e-0000-4000-8000-000000000000';
    const load = createLutLoader(urls(blobUrl), fetchFn, BASE);

    const text = await load('warm');

    expect(text).toBe('LUT_3D_SIZE 2');
    expect(fetchFn).toHaveBeenCalledWith(new URL(blobUrl));
  });

  it('rejects with E_INTERNAL without fetching when the URL is a data: URL', async () => {
    // prd §4: a data: URL has an opaque origin, never the app origin
    const fetchFn = fetchReturning(() => new Response(''));
    const load = createLutLoader(urls('data:text/plain,LUT_3D_SIZE%202'), fetchFn, BASE);

    const error = await rejection(load('warm'));

    expect(error.code).toBe('E_INTERNAL');
    expect(error.details).toEqual({ lutId: 'warm', origin: 'null' });
    expect(fetchFn).not.toHaveBeenCalled();
  });
});
