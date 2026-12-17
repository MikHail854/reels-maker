import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

import fma from '../src/review/fmaCatalog.json';
import freepd from '../src/review/musicCatalog.json';

it.each([...fma, ...freepd])('checks the bundled recording $title', (track) => {
  const bytes = readFileSync(new URL('../public/music/' + track.file, import.meta.url));
  expect(createHash('sha256').update(bytes).digest('hex')).toBe(track.sha256);
  expect(track.licence).toBe('CC0-1.0');
  expect(track.bpm).toBeGreaterThan(0);
  expect(track.start).toBeGreaterThanOrEqual(0);
});
