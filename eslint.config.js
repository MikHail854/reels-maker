// @ts-check
import js from '@eslint/js';
import { defineConfig } from 'eslint/config';
import { createNodeResolver, importX } from 'eslint-plugin-import-x';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import globals from 'globals';
import tseslint from 'typescript-eslint';

/**
 * Package boundaries (reels-conventions §1):
 * - core   → nothing but `zod` (and relative imports). No DOM / browser / Node globals.
 * - assets → data only, imports nothing from other packages.
 * - *-web  → core + own 3rd-party libs; allowed cross-imports: analysis-web → media-web,
 *            export-web → render-web.
 * - apps/web → everything.
 * - Nothing imports from apps/* or spikes/*.
 */
const WEB_PACKAGES = ['media-web', 'analysis-web', 'render-web', 'export-web'];

/** @type {Record<string, string[]>} */
const ALLOWED_WEB_CROSS_IMPORTS = {
  'analysis-web': ['media-web'],
  'export-web': ['render-web'],
};

const CONFIG_FILES = [
  '**/vite.config.ts',
  '**/vitest.config.ts',
  '**/vitest.browser.config.ts',
  'playwright.config.ts',
  'eslint.config.js',
];

/** Applies to every package: never reach into the app or spikes. */
const FORBID_APP_AND_SPIKES = {
  group: ['@trip-pack/web', '@trip-pack/web/*', '**/apps/**', '**/spikes/**'],
  message: 'Nothing may import from apps/* or spikes/* (reels-conventions §1).',
};

/** Browser, worker and Node globals that must never appear in pure core code. */
const CORE_FORBIDDEN_GLOBALS = [
  'window',
  'document',
  'navigator',
  'self',
  'location',
  'localStorage',
  'sessionStorage',
  'indexedDB',
  'IDBFactory',
  'caches',
  'fetch',
  'XMLHttpRequest',
  'WebSocket',
  'Worker',
  'SharedWorker',
  'ServiceWorker',
  'MessageChannel',
  'BroadcastChannel',
  'postMessage',
  'Blob',
  'File',
  'FileReader',
  'FileSystemHandle',
  'URL',
  'Image',
  'ImageData',
  'ImageBitmap',
  'createImageBitmap',
  'OffscreenCanvas',
  'HTMLCanvasElement',
  'WebGL2RenderingContext',
  'VideoFrame',
  'VideoDecoder',
  'VideoEncoder',
  'AudioData',
  'AudioDecoder',
  'AudioEncoder',
  'AudioContext',
  'WebAssembly',
  'requestAnimationFrame',
  'performance',
  'crypto',
  'process',
  'Buffer',
  'require',
  'module',
  '__dirname',
  '__filename',
].map((name) => ({
  name,
  message:
    'packages/core is pure TS: no DOM, browser, worker, WASM or Node globals (reels-conventions §1).',
}));

/** Node-only globals that must not appear in browser source (*-web packages, apps/web). */
const NODE_ONLY_GLOBALS = ['process', 'Buffer', 'require', '__dirname', '__filename'].map(
  (name) => ({
    name,
    message: 'Browser code must not use Node globals (reels-conventions §1).',
  }),
);

const NO_DEFAULT_EXPORT = {
  selector: 'ExportDefaultDeclaration',
  message: 'Use named exports only (reels-conventions §2).',
};

export default defineConfig(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/coverage/**',
      '**/.turbo/**',
      '**/playwright-report/**',
      '**/test-results/**',
      '.claude/**',
      'docs/**',
      'tools/**',
      'fixtures/**',
      // Third-party model/wasm files installed locally by tools/ml (git-ignored).
      '**/public/models/**',
    ],
  },

  // Base rules for all JS/TS.
  js.configs.recommended,
  tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    linterOptions: {
      reportUnusedDisableDirectives: 'error',
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/consistent-type-imports': ['error', { fixStyle: 'inline-type-imports' }],
      '@typescript-eslint/no-import-type-side-effects': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      'no-restricted-syntax': ['error', NO_DEFAULT_EXPORT],
      'no-restricted-imports': ['error', { patterns: [FORBID_APP_AND_SPIKES] }],
    },
  },
  {
    files: ['**/*.js'],
    extends: [tseslint.configs.disableTypeChecked],
  },

  // Relative imports must not reach into another workspace package (bypasses the rules below).
  {
    files: ['packages/**/*.{ts,tsx}', 'apps/**/*.{ts,tsx}', 'spikes/**/*.{ts,tsx}'],
    plugins: { 'import-x': importX },
    settings: {
      'import-x/resolver-next': [
        createNodeResolver({ extensions: ['.ts', '.tsx', '.js', '.json'] }),
      ],
    },
    rules: {
      'import-x/no-relative-packages': 'error',
    },
  },

  // packages/core: pure TS, only `zod`.
  {
    files: ['packages/core/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            FORBID_APP_AND_SPIKES,
            {
              regex: '^(?!zod(/|$)|vitest(/|$)|\\.{1,2}/)',
              message:
                'packages/core may import only `zod` and its own modules (reels-conventions §1).',
            },
          ],
        },
      ],
      'no-restricted-globals': ['error', ...CORE_FORBIDDEN_GLOBALS],
      'no-restricted-properties': [
        'error',
        {
          object: 'Math',
          property: 'random',
          message: 'Use the seeded RNG from packages/core/src/rng.ts (reels-conventions §2).',
        },
        {
          object: 'Date',
          property: 'now',
          message: 'core is deterministic: pass time in as an argument (reels-conventions §2).',
        },
      ],
      'no-restricted-syntax': [
        'error',
        NO_DEFAULT_EXPORT,
        {
          selector: "NewExpression[callee.name='Date'][arguments.length=0]",
          message: 'core is deterministic: `new Date()` without arguments is forbidden.',
        },
        {
          selector: "CallExpression[callee.name='Date']",
          message: 'core is deterministic: `Date()` returns the current time and is forbidden.',
        },
      ],
    },
  },
  // `vitest` is allowed only in core tests, not in core sources.
  {
    files: ['packages/core/src/**/*.{ts,tsx}'],
    ignores: ['packages/core/src/**/*.test.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            FORBID_APP_AND_SPIKES,
            {
              regex: '^(?!zod(/|$)|\\.{1,2}/)',
              message:
                'packages/core may import only `zod` and its own modules (reels-conventions §1).',
            },
          ],
        },
      ],
    },
  },

  // packages/assets: data only.
  {
    files: ['packages/assets/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            FORBID_APP_AND_SPIKES,
            {
              group: ['@trip-pack/*'],
              message: 'packages/assets is data only and imports no other package.',
            },
          ],
        },
      ],
    },
  },

  // *-web packages: core + allowed cross-imports only.
  ...WEB_PACKAGES.map((pkg) => {
    const allowed = ALLOWED_WEB_CROSS_IMPORTS[pkg] ?? [];
    return {
      files: [`packages/${pkg}/**/*.{ts,tsx}`],
      languageOptions: { globals: globals.browser },
      rules: {
        'no-restricted-imports': [
          'error',
          {
            patterns: [
              FORBID_APP_AND_SPIKES,
              {
                group: [
                  '@trip-pack/*',
                  '!@trip-pack/core',
                  ...allowed.map((name) => `!@trip-pack/${name}`),
                ],
                message: `packages/${pkg} may import only @trip-pack/core${allowed
                  .map((name) => `, @trip-pack/${name}`)
                  .join('')} (reels-conventions §1).`,
              },
            ],
          },
        ],
      },
    };
  }),

  // Browser source must not use Node globals.
  {
    files: ['packages/*-web/src/**/*.{ts,tsx}', 'apps/web/src/**/*.{ts,tsx}'],
    rules: { 'no-restricted-globals': ['error', ...NODE_ONLY_GLOBALS] },
  },

  // apps/web: React app, may import every package.
  {
    files: ['apps/web/src/**/*.{ts,tsx}'],
    extends: [reactHooks.configs.flat.recommended],
    languageOptions: { globals: globals.browser },
  },
  {
    files: ['apps/web/src/**/*.tsx'],
    extends: [reactRefresh.configs.vite],
  },
  {
    files: ['apps/web/e2e/**/*.ts'],
    languageOptions: { globals: globals.node },
  },

  // Tool config files require a default export and run in Node (must stay last to win).
  {
    files: CONFIG_FILES,
    languageOptions: { globals: globals.node },
    rules: { 'no-restricted-syntax': 'off', 'no-restricted-globals': 'off' },
  },
);
