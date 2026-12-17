/**
 * Full licence texts shipped with the app (`/licenses/*.txt`, linked from the About screen).
 * MIT, ISC and Apache-2.0 require the licence text with every copy, and a minified bundle drops
 * the comments, so the texts are collected from the installed packages: the runtime dependencies
 * of every workspace package, transitively. A package without a known text fails the build.
 */
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Plugin } from 'vite';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const TEXTS = join(ROOT, 'packages/assets/licenses');
const WORKSPACE_SCOPE = '@trip-pack/';

/** Texts of packages that publish none: a file in `packages/assets/licenses`, or a statement. */
const MISSING_TEXT: Readonly<Record<string, { file: string } | { statement: string }>> = {
  'onnxruntime-web': { file: 'MIT-onnxruntime.txt' },
  'onnxruntime-common': { file: 'MIT-onnxruntime.txt' },
  'guid-typescript': {
    statement:
      'ISC, as declared in its package.json (author: nicolas). The package ships no licence text.\n' +
      'https://github.com/NicolasDeveloper/guid-typescript',
  },
};

/** Models, data and fonts: not npm packages, texts kept in `packages/assets/licenses`. */
const ASSET_TEXTS: ReadonlyArray<readonly [title: string, file: string]> = [
  ['OpenAI CLIP ViT-B/32 (model) - MIT', 'MIT-openai-clip.txt'],
  ['LAION-Aesthetics Predictor V1 (model) - MIT', 'MIT-laion-aesthetic.txt'],
  [
    'MediaPipe BlazeFace and Face Landmarker, SFace from OpenCV Zoo (models) - Apache-2.0',
    'Apache-2.0.txt',
  ],
  ['Inter 4.1 (font) - OFL-1.1', 'OFL-1.1-Inter.txt'],
  ['GNU GPL 3.0, referenced by the LGPL-3.0 of libheif-js', 'GPL-3.0.txt'],
];

/** Attributions and source links that no licence text contains (prd 3.10), first in the file. */
const NOTICES = `City and country names: GeoNames (https://www.geonames.org/), cities15000, CC BY 4.0
(https://creativecommons.org/licenses/by/4.0/). The data is modified: fields were reduced, Russian
names added and the format re-encoded.

HEIC decoding uses libheif and libde265 through libheif-js, covered by the GNU LGPL 3.0. Both
licence texts (LGPL-3.0, GPL-3.0) are below. Source code:
  https://github.com/catdad-experiments/libheif-js/tree/v1.23.5
  https://github.com/strukturag/libheif/tree/v1.23.5
  https://github.com/strukturag/libde265/tree/v1.0.15

Mediabunny is covered by the MPL-2.0. Source code: https://github.com/Vanilagy/mediabunny

Music: FreePD and HoliznaCC0 (Free Music Archive), CC0-1.0
(https://github.com/OlegTestov/clipwright-music/releases/tag/v2).

Further notices, next to this file:
  mediapipe-NOTICE.txt
  onnxruntime-ThirdPartyNotices.txt
`;

type Manifest = {
  readonly version: string;
  readonly license?: string;
  readonly dependencies?: Readonly<Record<string, string>>;
};

/** One shipped npm package with its licence text. */
export type PackageLicense = {
  readonly name: string;
  readonly version: string;
  readonly license: string;
  readonly text: string;
  readonly dir: string;
};

function readManifest(dir: string): Manifest {
  return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as Manifest;
}

/** Node's lookup: the nearest `node_modules/<name>` from `from` upwards. */
function findPackage(name: string, from: string): string {
  for (let dir = from; ; dir = dirname(dir)) {
    const candidate = join(dir, 'node_modules', name);
    if (existsSync(join(candidate, 'package.json'))) return realpathSync(candidate);
    if (dirname(dir) === dir) throw new Error(`licences: ${name} is not installed (from ${from})`);
  }
}

function licenseText(dir: string, name: string): string {
  const file = readdirSync(dir).find((f) => /^(licen[cs]e|copying)(\.|$)/i.test(f));
  if (file !== undefined) return readFileSync(join(dir, file), 'utf8');
  const known = MISSING_TEXT[name];
  if (known === undefined) {
    throw new Error(`licences: ${name} has no licence text; add it to MISSING_TEXT`);
  }
  return 'file' in known ? readFileSync(join(TEXTS, known.file), 'utf8') : known.statement;
}

/** Runtime npm dependencies of all workspace packages, sorted by name (type packages skipped). */
export function collectPackageLicenses(): ReadonlyArray<PackageLicense> {
  const found = new Map<string, PackageLicense>();
  const visit = (dir: string): void => {
    for (const name of Object.keys(readManifest(dir).dependencies ?? {})) {
      if (name.startsWith(WORKSPACE_SCOPE) || name.startsWith('@types/')) continue;
      const target = findPackage(name, dir);
      if (found.has(target)) continue;
      const { version, license = 'UNKNOWN' } = readManifest(target);
      found.set(target, { name, version, license, text: licenseText(target, name), dir: target });
      visit(target);
    }
  };
  visit(join(ROOT, 'apps/web'));
  for (const entry of readdirSync(join(ROOT, 'packages'))) {
    const dir = join(ROOT, 'packages', entry);
    if (existsSync(join(dir, 'package.json'))) visit(dir);
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name, 'en'));
}

/** Files served under `/licenses/`, by file name. */
export function licenseFiles(): ReadonlyMap<string, string> {
  const packages = collectPackageLicenses();
  const mediapipe = packages.find((p) => p.name === '@mediapipe/tasks-vision');
  if (mediapipe === undefined) throw new Error('licences: @mediapipe/tasks-vision is missing');
  const sections = [
    ...ASSET_TEXTS.map(([title, file]) => ({
      title,
      text: readFileSync(join(TEXTS, file), 'utf8'),
    })),
    ...packages.map((p) => ({ title: `${p.name} ${p.version} - ${p.license}`, text: p.text })),
  ];
  const line = '='.repeat(80);
  const body = sections.map(({ title, text }) => `${line}\n${title}\n${line}\n\n${text}`);
  // The BOM makes browsers read a plain text/plain response as UTF-8 (author names).
  return new Map([
    [
      'third-party.txt',
      `\uFEFFThird-party licences of Trip Pack\n\n${NOTICES}\n${body.join('\n\n')}\n`,
    ],
    ['mediapipe-NOTICE.txt', readFileSync(join(mediapipe.dir, 'NOTICE'), 'utf8')],
    [
      'onnxruntime-ThirdPartyNotices.txt',
      readFileSync(join(TEXTS, 'onnxruntime-ThirdPartyNotices.txt'), 'utf8'),
    ],
  ]);
}

/** Emits {@link licenseFiles} into the build and serves them from the dev server. */
export function thirdPartyLicensesPlugin(): Plugin {
  return {
    name: 'trip-pack:third-party-licenses',
    generateBundle() {
      for (const [name, source] of licenseFiles()) {
        this.emitFile({ type: 'asset', fileName: `licenses/${name}`, source });
      }
    },
    configureServer(server) {
      server.middlewares.use('/licenses/', (req, res, next) => {
        const text = licenseFiles().get((req.url ?? '').replace(/^\//, '').split('?')[0] ?? '');
        if (text === undefined) {
          next();
          return;
        }
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.end(text);
      });
    },
  };
}
