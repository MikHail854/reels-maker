import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  contentSecurityPolicy,
  oversizedFiles,
  pagesHeadersFile,
  securityHeaders,
} from './securityHeaders';

/** `{ path: { header: value } }` of a `_headers` file (Cloudflare Pages format). */
function parseHeadersFile(text: string): Record<string, Record<string, string>> {
  const rules: Record<string, Record<string, string>> = {};
  let current: Record<string, string> | null = null;
  for (const line of text.split('\n')) {
    if (line.trim() === '' || line.startsWith('#')) continue;
    if (!line.startsWith(' ')) {
      current = {};
      rules[line.trim()] = current;
      continue;
    }
    const colon = line.indexOf(':');
    if (current) current[line.slice(0, colon).trim()] = line.slice(colon + 1).trim();
  }
  return rules;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

describe('pagesHeadersFile', () => {
  const rules = parseHeadersFile(pagesHeadersFile());

  it('applies exactly the production headers of vite preview to every path when deployed', () => {
    expect(rules['/*']).toEqual(securityHeaders(false));
  });

  it('carries COOP same-origin and COEP require-corp (cross-origin isolation) when deployed', () => {
    expect(rules['/*']?.['Cross-Origin-Opener-Policy']).toBe('same-origin');
    expect(rules['/*']?.['Cross-Origin-Embedder-Policy']).toBe('require-corp');
  });

  it('keeps connect-src same-origin so the MediaPipe usage logger is blocked when deployed', () => {
    // privacy: no request leaves the device (CLAUDE.md, T20c follow-up)
    const csp = rules['/*']?.['Content-Security-Policy'] ?? '';

    expect(csp).toContain("connect-src 'self' blob: data:;");
    expect(csp).not.toMatch(/https?:|unsafe-inline|ws:/);
  });

  it('switches off unused device features and pins HTTPS when deployed', () => {
    // prd 3.26.6
    const headers = rules['/*'] ?? {};

    for (const feature of ['camera', 'microphone', 'geolocation', 'payment']) {
      expect(headers['Permissions-Policy']).toContain(`${feature}=()`);
    }
    expect(headers['Strict-Transport-Security']).toMatch(/max-age=\d{8}/);
    expect(headers['Cross-Origin-Resource-Policy']).toBe('same-origin');
  });

  it('caches hashed assets immutably and revalidates the HTML entry point', () => {
    expect(rules['/assets/*']?.['Cache-Control']).toContain('immutable');
    expect(rules['/index.html']?.['Cache-Control']).toBe('no-cache');
    expect(rules['/']?.['Cache-Control']).toBe('no-cache');
  });

  it.each([
    '/',
    '/index.html',
    '/assets/index-abc123.js',
    '/models/clip-b32-openai/vision.quantized.onnx.part0',
    '/models/mediapipe/wasm-1.3.0/vision_wasm_module_internal.wasm',
  ])('applies exactly one Cache-Control rule to %s (Cloudflare joins duplicates)', (path) => {
    // Cloudflare Pages `_headers`: `*` matches any characters, including `/`.
    const matches = (pattern: string): boolean =>
      new RegExp(`^${pattern.split('*').map(escapeRegExp).join('.*')}$`).test(path);

    const cacheRules = Object.entries(rules).filter(
      ([pattern, headers]) => matches(pattern) && headers['Cache-Control'] !== undefined,
    );

    expect(cacheRules).toHaveLength(1);
  });
});

describe('contentSecurityPolicy', () => {
  it('adds inline scripts/styles and the HMR websocket only in dev', () => {
    expect(contentSecurityPolicy(true)).toContain("'unsafe-inline'");
    expect(contentSecurityPolicy(true)).toContain('ws:');
    expect(contentSecurityPolicy(false)).not.toContain("'unsafe-inline'");
  });
});

describe('oversizedFiles', () => {
  const dirs: string[] = [];

  afterEach(() => {
    dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
  });

  it('lists nested files over the limit and ignores files at the limit', () => {
    const dir = mkdtempSync(join(tmpdir(), 'trip-pack-dist-'));
    dirs.push(dir);
    mkdirSync(join(dir, 'models'));
    writeFileSync(join(dir, 'models', 'big.onnx'), new Uint8Array(11));
    writeFileSync(join(dir, 'ok.bin'), new Uint8Array(10));

    const found = oversizedFiles(dir, 10);

    expect(found).toEqual([`${join('models', 'big.onnx')} (11 bytes)`]);
  });
});
