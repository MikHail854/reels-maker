/**
 * Selection eval on a real trip (prd 3.14.3), opt-in: skipped unless `EVAL_TRIP_DIR` (trip folder)
 * and `EVAL_GOLDEN` (golden set = photos the user actually posted, `tools/ml/match_posted.py`)
 * are set. Opens `/?debug=1`, picks the folder, waits for review, reads `window.__tripPackDebug()`
 * and computes recall / rank metrics of the golden photos: exact (prd 3.14.3) and scene recall plus
 * per-carousel checks (prd 3.16.1). Records only — no assertions on scores.
 * Writes the result to `EVAL_OUT` (default `test-results/eval.json`) and prints a short table;
 * the full debug report goes next to it as `<EVAL_OUT without .json>.rows.json` (prd 3.15.1,
 * offline calibration), the caption dump (prd 3.22.8, owner gate on the phrase bank) as
 * `.captions.json` plus a readable `.captions.md`.
 * The output contains file names: keep it in `fixtures/private/` (never committed). See
 * `docs/eval.md`.
 *
 *   EVAL_TRIP_DIR=<folder> EVAL_GOLDEN=<posted_matches.json> [EVAL_OUT=<file>] \
 *     npx playwright test apps/web/e2e/eval.spec.ts
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { expect, test } from '@playwright/test';
import {
  type DebugCarousel,
  type DebugRole,
  type DebugRow,
  SLIDE_MAX_SIMILARITY,
  type SubjectKind,
} from '@trip-pack/core';

import type { DebugCaption, DebugReport, DebugTarget } from '../src/debug/debugMode';

const TRIP_DIR = process.env['EVAL_TRIP_DIR'] ?? '';
const GOLDEN = process.env['EVAL_GOLDEN'] ?? '';
const OUT = process.env['EVAL_OUT'] ?? 'test-results/eval.json';
/** `EVAL_OUT` with `.json` replaced by (or, without it, followed by) `suffix`. */
const outWith = (suffix: string): string =>
  OUT.endsWith('.json') ? `${OUT.slice(0, -'.json'.length)}${suffix}` : `${OUT}${suffix}`;
/** Full debug report dump (prd 3.15.1). */
const ROWS_OUT = outWith('.rows.json');
/** Caption dump per carousel (prd 3.22.8) and its owner-readable table. */
const CAPTIONS_OUT = outWith('.captions.json');
const CAPTIONS_MD_OUT = outWith('.captions.md');

// Same GPU setup as perf.spec.ts (headless Chromium otherwise falls back to SwiftShader).
const GPU_ARGS = ['--enable-gpu', ...(process.platform === 'win32' ? ['--use-angle=d3d11'] : [])];
test.use({ launchOptions: { args: GPU_ARGS } });

/** One matched slide of a posted carousel (`posted_matches.json`). */
type GoldenSlide = {
  readonly screenshot: string;
  /** Basename of the original, case as on disk. */
  readonly file: string;
  readonly runnerUp: string | null;
  readonly flags: ReadonlyArray<string>;
};
type GoldenFile = {
  readonly posts: ReadonlyArray<{
    readonly name: string;
    readonly slides: ReadonlyArray<GoldenSlide>;
  }>;
};

const SUMMARY_ROLES: ReadonlySet<DebugRole> = new Set(['summary_cover', 'summary_slide']);
const CAROUSEL_ROLES: ReadonlySet<DebugRole> = new Set([
  ...SUMMARY_ROLES,
  'chapter_cover',
  'chapter_slide',
]);

/** prd 3.16.1: a scene sibling is in the same chapter, at most 10 min apart ... */
const SCENE_MAX_DT_MS = 10 * 60_000;
/** ... with `cosine(embedding) ≥ 0.90` (prd 3.16.1). */
const SCENE_MIN_COSINE = 0.9;
/** prd 3.16.3 subject kind of a stranger-dominated photo (never a carousel candidate). */
const STRANGER_KIND: SubjectKind = 'stranger';

const baseName = (path: string): string => path.split(/[\\/]/).at(-1) ?? path;

/** Golden slides of all posts, deduplicated by file (prd 3.14.3: golden count). */
function goldenSlides(golden: GoldenFile): GoldenSlide[] {
  const byFile = new Map<string, GoldenSlide>();
  for (const slide of golden.posts.flatMap((p) => p.slides)) {
    if (!byFile.has(slide.file)) byFile.set(slide.file, slide);
  }
  return [...byFile.values()];
}

/** Indexes of the report rows (first row wins on duplicate basenames). */
function indexRows(rows: ReadonlyArray<DebugRow>) {
  const byName = new Map<string, DebugRow>();
  for (const r of rows)
    if (!byName.has(baseName(r.relativePath))) byName.set(baseName(r.relativePath), r);
  return { byName, byId: new Map(rows.map((r) => [r.itemId, r])) };
}

type Index = ReturnType<typeof indexRows>;

/**
 * prd 3.14.3: a golden photo is hit when it is in `selected`, or its `runnerUp` is and the entry
 * is flagged `ambiguous`, or a `duplicateOf` partner (either direction) is.
 */
function isHit(g: GoldenSlide, selected: ReadonlyArray<DebugRow>, index: Index): boolean {
  const ids = new Set(selected.map((r) => r.itemId));
  const row = index.byName.get(g.file);
  const runnerUp = g.runnerUp === null ? undefined : index.byName.get(g.runnerUp);
  if (row !== undefined && ids.has(row.itemId)) return true;
  if (g.flags.includes('ambiguous') && runnerUp !== undefined && ids.has(runnerUp.itemId)) {
    return true;
  }
  if (row === undefined) return false;
  if (row.duplicateOf !== null && ids.has(row.duplicateOf)) return true;
  return selected.some((r) => r.duplicateOf === row.itemId);
}

/** Cosine of two embeddings (rows hold them rounded, so normalise again); `null` when one is missing. */
function cosine(a: DebugRow, b: DebugRow): number | null {
  const x = a.embedding;
  const y = b.embedding;
  if (x === null || y === null || x.length !== y.length) return null;
  let dot = 0;
  let nx = 0;
  let ny = 0;
  x.forEach((v, i) => {
    const w = y[i] ?? 0;
    dot += v * w;
    nx += v * v;
    ny += w * w;
  });
  return nx === 0 || ny === 0 ? null : dot / Math.sqrt(nx * ny);
}

/** prd 3.16.1: same chapter, `|Δt| ≤ 10 min`, `cosine ≥ 0.90`; missing data → not a sibling. */
function isSceneSibling(golden: DebugRow, slide: DebugRow): boolean {
  if (golden.chapterId === null || golden.chapterId !== slide.chapterId) return false;
  if (Math.abs(golden.capturedAt - slide.capturedAt) > SCENE_MAX_DT_MS) return false;
  const cos = cosine(golden, slide);
  return cos !== null && cos >= SCENE_MIN_COSINE;
}

/**
 * prd 3.16.1: a golden photo is scene-found when it is hit exactly ({@link isHit}: itself,
 * ambiguous runner-up, near-duplicate partner) or a selected slide is its scene sibling.
 */
function isSceneHit(g: GoldenSlide, selected: ReadonlyArray<DebugRow>, index: Index): boolean {
  if (isHit(g, selected, index)) return true;
  const row = index.byName.get(g.file);
  return row !== undefined && selected.some((r) => isSceneSibling(row, r));
}

/** prd 3.16.1: per carousel slide count, near-identical slide pairs and stranger slides. */
function carouselChecks(carousels: ReadonlyArray<DebugCarousel>, index: Index) {
  return carousels.map((c) => {
    const slides = c.itemIds.flatMap((id) => {
      const r = index.byId.get(id);
      return r === undefined ? [] : [r];
    });
    const similarPairs = slides.flatMap((a, i) =>
      slides.slice(i + 1).flatMap((b) => {
        const cos = cosine(a, b);
        return cos === null || cos < SLIDE_MAX_SIMILARITY
          ? []
          : [{ a: baseName(a.relativePath), b: baseName(b.relativePath), cosine: round(cos) }];
      }),
    );
    const kinds: ReadonlyArray<SubjectKind | null> = slides.map((r) => r.terms.subjectKind);
    return {
      key: c.key,
      chapterId: c.chapterId,
      slideCount: c.itemIds.length,
      similarPairs,
      strangerSlides: kinds.filter((k) => k === STRANGER_KIND).length,
    };
  });
}

function median(values: ReadonlyArray<number>): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[mid] ?? null)
    : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

const round = (v: number): number => Math.round(v * 1000) / 1000;

/** Eval metrics (prd 3.14.3). */
function evaluate(report: DebugReport, golden: ReadonlyArray<GoldenSlide>) {
  const index = indexRows(report.rows);
  const summary = report.rows.filter((r) => SUMMARY_ROLES.has(r.role));
  const carousel = report.rows.filter((r) => CAROUSEL_ROLES.has(r.role));
  const kept = report.rows.filter((r) => r.role !== 'excluded');
  const rankOf = new Map(
    [...kept].sort((a, b) => b.cover - a.cover).map((r, i) => [r.itemId, i + 1]),
  );
  const recall = (selected: ReadonlyArray<DebugRow>) =>
    round(golden.filter((g) => isHit(g, selected, index)).length / Math.max(1, golden.length));
  const sceneRecall = (selected: ReadonlyArray<DebugRow>) =>
    round(golden.filter((g) => isSceneHit(g, selected, index)).length / Math.max(1, golden.length));

  const perPhoto = golden.map((g) => {
    const row = index.byName.get(g.file);
    return {
      file: g.file,
      found: row !== undefined,
      role: row?.role ?? null,
      rank: row === undefined ? null : (rankOf.get(row.itemId) ?? null),
      cover: row === undefined ? null : round(row.cover),
      inSummary: isHit(g, summary, index),
      inCarousel: isHit(g, carousel, index),
      inSummaryScene: isSceneHit(g, summary, index), // prd 3.16.1
      inCarouselScene: isSceneHit(g, carousel, index),
      kept: isHit(g, kept, index),
    };
  });
  const roleCounts: Partial<Record<DebugRole, number>> = {};
  for (const r of report.rows) roleCounts[r.role] = (roleCounts[r.role] ?? 0) + 1;
  const goldenNames = new Set(golden.map((g) => g.file));

  return {
    goldenCount: golden.length,
    keptCount: kept.length,
    summaryRecall: recall(summary),
    carouselRecall: recall(carousel),
    keptRecall: recall(kept),
    summarySceneRecall: sceneRecall(summary), // prd 3.16.1
    carouselSceneRecall: sceneRecall(carousel),
    carousels: carouselChecks(report.carousels, index),
    excludedGolden: perPhoto
      .filter((p) => p.role === 'excluded')
      .map((p) => {
        const row = index.byName.get(p.file);
        const dupId = row?.duplicateOf ?? null;
        const partner = dupId === null ? undefined : index.byId.get(dupId);
        return {
          file: p.file,
          reason: row?.excludeReason ?? null,
          duplicateOf: partner?.relativePath ?? null,
        };
      }),
    missingGolden: perPhoto.filter((p) => !p.found).map((p) => p.file),
    goldenRank: {
      median: median(perPhoto.flatMap((p) => (p.rank === null ? [] : [p.rank]))),
      perPhoto: perPhoto.map(({ file, rank }) => ({ file, rank })),
    },
    perPhoto,
    summarySlides: [...summary]
      .sort((a, b) => Number(b.role === 'summary_cover') - Number(a.role === 'summary_cover'))
      .map((r) => ({
        file: baseName(r.relativePath),
        role: r.role,
        golden: goldenNames.has(baseName(r.relativePath)),
        cover: round(r.cover),
        quality: round(r.quality),
        terms: r.terms,
      })),
    roleCounts,
  };
}

/**
 * Caption summary (prd 3.22.8): carousels per generation scene, fallback captions among variant 0,
 * variants breaking a style rule (prd 3.22.8.2; expected 0), distinct templates among variant 0.
 */
function captionStats(captions: ReadonlyArray<DebugCaption>) {
  const perScene: Record<string, number> = {};
  for (const c of captions) perScene[c.scene] = (perScene[c.scene] ?? 0) + 1;
  const first = captions.map((c) => c.variants[0]).filter((v) => v !== undefined);
  return {
    carousels: captions.length,
    perScene,
    people: captions.filter((c) => c.people).length,
    withPlace: captions.filter((c) => c.place !== null).length,
    fallbackV0: first.filter((v) => v.templateId === null).length,
    distinctTemplatesV0: new Set(first.map((v) => v.templateId)).size,
    styleViolations: captions.flatMap((c) =>
      c.variants
        .filter((v) => v.violations.length > 0)
        .map((v) => ({ key: c.key, variant: v.variant, violations: v.violations })),
    ),
  };
}

const mdCell = (text: string): string => text.replaceAll('|', '\\|').replaceAll('\n', ' ');

/** Owner-readable caption table (Markdown); holds place names — private output only. */
function captionsMarkdown(captions: ReadonlyArray<DebugCaption>): string {
  const head =
    '| Carousel | Scene (raw best, mean, share) | Place | People | Hour | v0 | v1 | v2 |\n' +
    '|---|---|---|---|---|---|---|---|\n';
  const rows = captions.map((c) => {
    const d = c.sceneDetail;
    const scene =
      d === null ? c.scene : `${c.scene} (${d.best}, ${String(d.mean)}, ${String(d.argmaxShare)})`;
    const variants = [0, 1, 2].map((i) => {
      const v = c.variants[i];
      return v === undefined ? '' : mdCell(`${v.text} [${v.templateId ?? 'fallback'}]`);
    });
    return `| ${mdCell(c.key)} | ${scene} | ${mdCell(c.place ?? '—')} | ${c.people ? 'yes' : 'no'} (${String(c.faceSlides)}) | ${String(c.coverHour)} | ${variants.join(' | ')} |`;
  });
  return `${head}${rows.join('\n')}\n`;
}

test.describe('selection eval (prd 3.14.3)', () => {
  test.skip(TRIP_DIR === '' || GOLDEN === '', 'opt-in: set EVAL_TRIP_DIR and EVAL_GOLDEN');
  test.describe.configure({ timeout: 3 * 60 * 60_000 });

  test('records golden-photo recall and rank on the trip folder', async ({ page }) => {
    const golden = goldenSlides(JSON.parse(readFileSync(GOLDEN, 'utf8')) as GoldenFile);
    await page.goto('/?debug=1');
    await page.getByTestId('input-folder').setInputFiles(TRIP_DIR);
    await expect(page.getByTestId('picked-count')).toBeVisible({ timeout: 120_000 });
    await page.getByTestId('start').click();
    await expect(page.getByTestId('screen-review')).toBeVisible({ timeout: 60 * 60_000 });

    const report = await page.evaluate(() => (window as DebugTarget).__tripPackDebug?.() ?? null);
    expect(report, 'window.__tripPackDebug() in debug mode').not.toBeNull();
    if (report === null) return;
    const captions = await page.evaluate(
      async () => (await (window as DebugTarget).__tripPackCaptions?.()) ?? null,
    );
    expect(captions, 'window.__tripPackCaptions() in debug mode').not.toBeNull();
    const result = {
      settings: report.settings,
      warnings: report.warnings,
      ...evaluate(report, golden),
      captions: captionStats(captions ?? []), // prd 3.22.8
    };

    // prd 3.16.3: face identity vectors are biometric — never in a dump (rows carry no features).
    const dump = JSON.stringify(report, null, 2);
    expect(dump, 'the debug report must not contain face identities').not.toContain('identities');
    mkdirSync(dirname(OUT), { recursive: true });
    writeFileSync(OUT, JSON.stringify(result, null, 2));
    writeFileSync(ROWS_OUT, dump);
    writeFileSync(CAPTIONS_OUT, JSON.stringify(captions, null, 2));
    writeFileSync(CAPTIONS_MD_OUT, captionsMarkdown(captions ?? []));
    console.log(
      `golden ${String(result.goldenCount)} · summaryRecall ${String(result.summaryRecall)} · ` +
        `carouselRecall ${String(result.carouselRecall)} · keptRecall ${String(result.keptRecall)} · ` +
        `summarySceneRecall ${String(result.summarySceneRecall)} · ` +
        `carouselSceneRecall ${String(result.carouselSceneRecall)} · ` +
        `median rank ${String(result.goldenRank.median)} of ${String(result.keptCount)} kept`,
    );
    console.table(
      result.perPhoto.map(
        ({ file, role, rank, cover, inSummary, inCarousel, inSummaryScene, inCarouselScene }) => ({
          file,
          role,
          rank,
          cover,
          inSummary,
          inCarousel,
          inSummaryScene,
          inCarouselScene,
        }),
      ),
    );
    console.table(
      result.carousels.map(({ key, slideCount, similarPairs, strangerSlides }) => ({
        carousel: key,
        slideCount,
        similarPairs: similarPairs.length,
        strangerSlides,
      })),
    );
    console.log(`captions ${JSON.stringify(result.captions)}`);
    console.log(`written to ${OUT}, ${ROWS_OUT}, ${CAPTIONS_OUT} and ${CAPTIONS_MD_OUT}`);
  });
});
