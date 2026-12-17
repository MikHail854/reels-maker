import { describe, expect, it } from 'vitest';

import { collectPackageLicenses, licenseFiles } from './thirdPartyLicenses';

describe('third-party licences', () => {
  it('finds a licence text for every shipped package, transitive ones included', () => {
    const packages = collectPackageLicenses();

    const names = packages.map((p) => p.name);
    expect(names).toEqual(
      expect.arrayContaining(['react', 'scheduler', 'onnxruntime-web', 'libheif-js', 'client-zip']),
    );
    expect(names.filter((n) => n.startsWith('@trip-pack/'))).toEqual([]);
    expect(packages.filter((p) => p.text.trim().length < 50)).toEqual([]);
  });

  it('ships no package under a forbidden licence', () => {
    const forbidden = collectPackageLicenses().filter((p) => /(^|[^L])GPL|UNKNOWN/.test(p.license));

    expect(forbidden.map((p) => `${p.name}: ${p.license}`)).toEqual([]);
  });

  it('names the attributions, sources and notice files that are not shown on the screen', () => {
    const files = licenseFiles();

    // prd 3.10: GeoNames attribution; LGPL-3.0 notice with the sources of the shipped versions
    const all = files.get('third-party.txt') ?? '';
    const libheif = collectPackageLicenses().find((p) => p.name === 'libheif-js');
    expect(all).toContain('CC BY 4.0');
    expect(all).toContain(`catdad-experiments/libheif-js/tree/v${libheif?.version ?? '?'}`);
    expect(all).toContain('GNU LESSER GENERAL PUBLIC LICENSE');
    expect(all).toContain('HoliznaCC0');
    for (const name of files.keys()) {
      if (name !== 'third-party.txt') expect(all).toContain(name);
    }
  });

  it('includes the model, font and GPL texts and the separate notice files', () => {
    const files = licenseFiles();

    const all = files.get('third-party.txt') ?? '';
    expect(all).toContain('Copyright (c) 2021 OpenAI');
    expect(all).toContain('Copyright (c) 2022 LAION AI');
    expect(all).toContain('The Inter Project Authors');
    expect(all).toContain('GNU GENERAL PUBLIC LICENSE');
    expect(files.get('mediapipe-NOTICE.txt')?.length).toBeGreaterThan(1000);
    expect(files.get('onnxruntime-ThirdPartyNotices.txt')?.length).toBeGreaterThan(1000);
  });
});
