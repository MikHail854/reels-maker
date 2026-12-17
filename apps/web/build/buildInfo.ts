import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

import type { Plugin } from 'vite';

function gitCommit(): string | null {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null; // built outside a git checkout
  }
}

/** Build only: version, date and commit for the About screen (`src/about/appInfo.ts`). */
export function buildInfoPlugin(): Plugin {
  return {
    name: 'trip-pack:build-info',
    apply: 'build',
    config() {
      const manifest = JSON.parse(
        readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
      ) as { version: string };
      const info = {
        version: manifest.version,
        date: new Date().toISOString().slice(0, 10),
        commit: gitCommit(),
      };
      return { define: { __BUILD_INFO__: JSON.stringify(info) } };
    },
  };
}
