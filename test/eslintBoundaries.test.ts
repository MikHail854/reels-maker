import { fileURLToPath } from 'node:url';

import { ESLint } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, expect, it } from 'vitest';

/**
 * Locks the package-boundary rules of `eslint.config.js` (reels-conventions §1, §2).
 * Code is linted as if it lived at `<location>/<relPath>`; type-aware rules are disabled
 * because the probe files do not exist on disk (the boundary rules are syntactic).
 */
const ROOT_DIR = fileURLToPath(new URL('..', import.meta.url));

/** Message of the pattern that forbids importing apps/* and spikes/* (eslint.config.js). */
const FORBID_APP_AND_SPIKES_TEXT = 'Nothing may import from apps/* or spikes/*';

const eslint = new ESLint({
  cwd: ROOT_DIR,
  overrideConfig: [
    tseslint.configs.disableTypeChecked,
    { languageOptions: { parserOptions: { projectService: false } } },
  ],
});

const WEB_PACKAGES = ['media-web', 'analysis-web', 'render-web', 'export-web'] as const;
const ALL_LOCATIONS = [
  'packages/core',
  'packages/assets',
  ...WEB_PACKAGES.map((pkg) => `packages/${pkg}`),
  'apps/web',
] as const;

type LintMessage = { ruleId: string; message: string };

/** Lints `code` as `<location>/<relPath>`; fatal / ignore notices get the `fatal: ` prefix. */
async function lintMessages(
  location: string,
  code: string,
  relPath = 'src/probe.ts',
): Promise<LintMessage[]> {
  const [result] = await eslint.lintText(code, { filePath: `${ROOT_DIR}${location}/${relPath}` });
  if (!result) {
    throw new Error(`ESLint returned no result for ${location}/${relPath}`);
  }
  return result.messages.map((message) => ({
    ruleId: message.ruleId ?? `fatal: ${message.message}`,
    message: message.message,
  }));
}

/** Same as {@link lintMessages} but returns only the rule ids. */
async function lintRuleIds(location: string, code: string, relPath?: string): Promise<string[]> {
  const messages = await lintMessages(location, code, relPath);
  return messages.map((message) => message.ruleId);
}

function importing(specifier: string): string {
  return `import { PACKAGE_NAME } from '${specifier}';\n\nexport const probe = PACKAGE_NAME;\n`;
}

describe('eslint boundaries: core', () => {
  it('reports nothing when core imports zod', async () => {
    const code = "import { z } from 'zod';\n\nexport const schema = z.string();\n";

    const ruleIds = await lintRuleIds('packages/core', code);

    expect(ruleIds).toEqual([]);
  });

  it('reports nothing when core imports a zod subpath', async () => {
    const code = "import { z } from 'zod/v4';\n\nexport const schema = z.string();\n";

    const ruleIds = await lintRuleIds('packages/core', code);

    expect(ruleIds).toEqual([]);
  });

  it('reports nothing when core imports its own module by relative path', async () => {
    const ruleIds = await lintRuleIds('packages/core', importing('./index'));

    expect(ruleIds).toEqual([]);
  });

  it('reports a restricted import when core imports a web package', async () => {
    const ruleIds = await lintRuleIds('packages/core', importing('@trip-pack/media-web'));

    expect(ruleIds).toEqual(['no-restricted-imports']);
  });

  it('reports a restricted import when core imports a Node builtin', async () => {
    const code = "import { readFile } from 'node:fs';\n\nexport const probe = readFile;\n";

    const ruleIds = await lintRuleIds('packages/core', code);

    expect(ruleIds).toEqual(['no-restricted-imports']);
  });

  it('reports a restricted import when core source imports vitest', async () => {
    const code = "import { describe } from 'vitest';\n\nexport const probe = describe;\n";

    const ruleIds = await lintRuleIds('packages/core', code);

    expect(ruleIds).toEqual(['no-restricted-imports']);
  });

  it('reports nothing when a core test imports vitest', async () => {
    const code = "import { describe } from 'vitest';\n\nexport const probe = describe;\n";

    const ruleIds = await lintRuleIds('packages/core', code, 'test/probe.test.ts');

    expect(ruleIds).toEqual([]);
  });

  it('reports a relative package import when core reaches into another package by path', async () => {
    const ruleIds = await lintRuleIds('packages/core', importing('../../media-web/src/index'));

    expect(ruleIds).toEqual(['import-x/no-relative-packages']);
  });

  it('reports a restricted property when core calls Math.random', async () => {
    const ruleIds = await lintRuleIds('packages/core', 'export const probe = Math.random();\n');

    expect(ruleIds).toEqual(['no-restricted-properties']);
  });

  it('reports a restricted property when core calls Date.now', async () => {
    const ruleIds = await lintRuleIds('packages/core', 'export const probe = Date.now();\n');

    expect(ruleIds).toEqual(['no-restricted-properties']);
  });

  it('reports restricted syntax when core constructs Date without arguments', async () => {
    const ruleIds = await lintRuleIds('packages/core', 'export const probe = new Date();\n');

    expect(ruleIds).toEqual(['no-restricted-syntax']);
  });

  it('reports nothing when core constructs Date from a timestamp', async () => {
    const ruleIds = await lintRuleIds('packages/core', 'export const probe = new Date(0);\n');

    expect(ruleIds).toEqual([]);
  });

  it('reports restricted syntax when core calls Date as a function', async () => {
    const ruleIds = await lintRuleIds('packages/core', 'export const probe = Date();\n');

    expect(ruleIds).toEqual(['no-restricted-syntax']);
  });

  it.each(['window', 'document', 'process', 'Buffer', 'require'])(
    'reports a restricted global when core uses %s',
    async (name) => {
      const ruleIds = await lintRuleIds('packages/core', `export const probe = ${name};\n`);

      expect(ruleIds).toEqual(['no-restricted-globals']);
    },
  );

  it('reports restricted syntax when core uses a default export', async () => {
    const ruleIds = await lintRuleIds('packages/core', 'export default 1;\n');

    expect(ruleIds).toEqual(['no-restricted-syntax']);
  });
});

describe('eslint boundaries: web packages', () => {
  it.each([
    ['media-web', 'render-web'],
    ['render-web', 'export-web'],
    ['analysis-web', 'render-web'],
    ['export-web', 'media-web'],
  ])('reports a restricted import when %s imports %s', async (pkg, target) => {
    const ruleIds = await lintRuleIds(`packages/${pkg}`, importing(`@trip-pack/${target}`));

    expect(ruleIds).toEqual(['no-restricted-imports']);
  });

  it.each([
    ['analysis-web', 'media-web'],
    ['export-web', 'render-web'],
  ])('reports nothing when %s imports %s', async (pkg, target) => {
    const ruleIds = await lintRuleIds(`packages/${pkg}`, importing(`@trip-pack/${target}`));

    expect(ruleIds).toEqual([]);
  });

  it.each(WEB_PACKAGES)('reports nothing when %s imports core', async (pkg) => {
    const ruleIds = await lintRuleIds(`packages/${pkg}`, importing('@trip-pack/core'));

    expect(ruleIds).toEqual([]);
  });

  it('reports nothing when media-web imports a third-party package', async () => {
    const ruleIds = await lintRuleIds('packages/media-web', importing('comlink'));

    expect(ruleIds).toEqual([]);
  });

  it('reports a relative package import when media-web reaches into core by path', async () => {
    const ruleIds = await lintRuleIds('packages/media-web', importing('../../core/src/index'));

    expect(ruleIds).toEqual(['import-x/no-relative-packages']);
  });

  it.each([
    ['packages/media-web', 'process'],
    ['packages/analysis-web', 'Buffer'],
    ['packages/render-web', 'require'],
    ['packages/export-web', '__dirname'],
    ['apps/web', 'process'],
    ['apps/web', '__filename'],
  ])('reports a restricted global when %s source uses %s', async (location, name) => {
    const ruleIds = await lintRuleIds(location, `export const probe = ${name};\n`);

    expect(ruleIds).toEqual(['no-restricted-globals']);
  });

  it('reports restricted syntax when a web package uses a default export', async () => {
    const ruleIds = await lintRuleIds('packages/render-web', 'export default 1;\n');

    expect(ruleIds).toEqual(['no-restricted-syntax']);
  });
});

describe('eslint boundaries: assets', () => {
  it('reports a restricted import when assets imports core', async () => {
    const ruleIds = await lintRuleIds('packages/assets', importing('@trip-pack/core'));

    expect(ruleIds).toEqual(['no-restricted-imports']);
  });
});

describe('eslint boundaries: apps/web', () => {
  it.each(['core', 'assets', ...WEB_PACKAGES])(
    'reports nothing when the app imports %s',
    async (pkg) => {
      const ruleIds = await lintRuleIds('apps/web', importing(`@trip-pack/${pkg}`));

      expect(ruleIds).toEqual([]);
    },
  );

  it('reports nothing when a Playwright spec uses process', async () => {
    const ruleIds = await lintRuleIds(
      'apps/web',
      'export const probe = process.env;\n',
      'e2e/probe.spec.ts',
    );

    expect(ruleIds).toEqual([]);
  });

  it('reports nothing when the Vite config uses process and a default export', async () => {
    const ruleIds = await lintRuleIds(
      'apps/web',
      "export default { mode: process.env['MODE'] };\n",
      'vite.config.ts',
    );

    expect(ruleIds).toEqual([]);
  });
});

describe('eslint boundaries: apps and spikes', () => {
  const forbidAppAndSpikes = {
    ruleId: 'no-restricted-imports',
    message: expect.stringContaining(FORBID_APP_AND_SPIKES_TEXT) as unknown,
  };

  it.each(ALL_LOCATIONS)(
    'reports the apps/spikes restriction when %s imports the web app',
    async (location) => {
      const messages = await lintMessages(location, importing('@trip-pack/web'));

      expect(messages).toContainEqual(forbidAppAndSpikes);
    },
  );

  it.each(ALL_LOCATIONS)(
    'reports the apps/spikes restriction when %s deep-imports the web app',
    async (location) => {
      const messages = await lintMessages(location, importing('@trip-pack/web/src/App'));

      expect(messages).toContainEqual(forbidAppAndSpikes);
    },
  );

  it.each(ALL_LOCATIONS)(
    'reports the apps/spikes restriction when %s imports a spike',
    async (location) => {
      const messages = await lintMessages(location, importing('../../../spikes/images/src/main'));

      expect(messages).toContainEqual(forbidAppAndSpikes);
    },
  );
});

describe('eslint boundaries: ignores', () => {
  it('reports only an ignore notice when the file is under an ignored path', async () => {
    const ruleIds = await lintRuleIds('docs', 'export const probe = Math.random();\n');

    expect(ruleIds).toEqual([expect.stringMatching(/^fatal: File ignored/)]);
  });
});
