import { AppError, EMPTY_PLAN_OVERRIDES, type PlanOverrides } from '@trip-pack/core';
import type { PickedFile } from '@trip-pack/media-web';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { RebuildResult, SettingsChange } from '../pipeline/rebuild';
import type { RunTripOptions, TripDraft } from '../pipeline/runTrip';
import type { TripSession } from '../pipeline/session';
import { createAppStore, type StoreDeps } from './store';

// --- fakes -------------------------------------------------------------------------------

type Settings = TripSession['settings'];

const SETTINGS: Settings = {
  dateRange: null,
  carouselSize: 10,
  look: 'natural',
  format: '4:5',
  seed: 7,
};

function fakeSession(
  patch: { settings?: Partial<Settings>; overrides?: PlanOverrides; chapters?: number } = {},
  warnings: ReadonlyArray<AppError> = [],
): TripSession {
  const settings = { ...SETTINGS, ...patch.settings };
  const plan = {
    chapters: Array.from({ length: patch.chapters ?? 1 }, (_, i) => ({ id: `c${String(i)}` })),
    excluded: [],
  };
  return {
    settings,
    overrides: patch.overrides ?? EMPTY_PLAN_OVERRIDES,
    plan,
    applied: { plan, skipCarousels: [] },
    warnings,
  } as unknown as TripSession;
}

function picked(n: number): PickedFile[] {
  return Array.from({ length: n }, (_, i) => ({
    file: new File(['x'], `p${String(i)}.jpg`),
    relativePath: `trip/p${String(i)}.jpg`,
  }));
}

/** A `runTrip` whose runs are resolved/rejected by the test. */
function controllableRunTrip() {
  const runs: Array<{
    options: RunTripOptions;
    resolve: (s: TripSession) => void;
    reject: (e: unknown) => void;
  }> = [];
  const runTrip = vi.fn(
    (options: RunTripOptions) =>
      new Promise<TripSession>((resolve, reject) => {
        runs.push({ options, resolve, reject });
      }),
  );
  const last = () => {
    const run = runs.at(-1);
    if (run === undefined) throw new Error('no run started');
    return run;
  };
  return { runTrip, runs, last };
}

function makeStore(deps: Partial<StoreDeps> = {}) {
  let seed = 100;
  return createAppStore({
    missingEssentials: () => [],
    randomSeed: () => ++seed,
    saveOverrides: () => Promise.resolve(),
    ...deps,
  });
}

function modelWarning(asset: string): AppError {
  return new AppError('E_MODEL_LOAD_FAILED', 'model failed', {
    details: { asset, reason: 'http' },
  });
}

function storageWarning(reason: string): AppError {
  return new AppError('E_STORAGE_QUOTA', 'cache off', { details: { reason } });
}

afterEach(() => {
  vi.restoreAllMocks();
});

// --- tests -------------------------------------------------------------------------------

describe('createAppStore', () => {
  it('starts on the pick screen with PRD default settings when the browser is supported', () => {
    const store = makeStore();

    const state = store.getState();

    expect(state.screen).toBe('pick');
    // prd 2.1: carouselSize 10, look natural, all dates, random seed; prd 3.22.3: format 4:5
    expect(state.settings).toEqual({
      dateRange: null,
      carouselSize: 10,
      look: 'natural',
      format: '4:5',
      seed: 101,
    });
  });

  it('shows the unsupported screen and ignores navigation when an essential API is missing', async () => {
    // prd §4 E_UNSUPPORTED_BROWSER
    const { runTrip } = controllableRunTrip();
    const store = makeStore({ missingEssentials: () => ['webgl2'], runTrip });

    store.getState().go('pick');
    await store.getState().startTrip(picked(1));

    expect(store.getState().screen).toBe('unsupported');
    expect(store.getState().missing).toEqual(['webgl2']);
    expect(runTrip).not.toHaveBeenCalled();
  });
});

// prd 3.27: picks accumulate
describe('pick selection', () => {
  const loose: PickedFile = { file: new File(['x'], 'a.jpg'), relativePath: 'a.jpg' };

  it('keeps the earlier files when more files are added', () => {
    const store = makeStore();
    const files = picked(2);

    expect(store.getState().addPicked(files)).toBe(2);
    expect(store.getState().addPicked([loose])).toBe(1);

    expect(store.getState().picked).toEqual([...files, loose]);
    expect(store.getState().pickSources.map((s) => s.folder)).toEqual(['trip', null]);
  });

  it('reports no new files and keeps the selection when the same files are added again', () => {
    const store = makeStore();
    const files = picked(2);
    store.getState().addPicked(files);
    const before = store.getState().picked;

    expect(store.getState().addPicked(files)).toBe(0);

    expect(store.getState().picked).toBe(before);
  });

  it('reports the unreadable entries of the latest pick only', () => {
    const store = makeStore();
    store.getState().addPicked([loose], 2);

    store.getState().addPicked([loose], 1);
    expect(store.getState().pickSkippedUnreadable).toBe(1);

    store.getState().addPicked(picked(1));
    expect(store.getState().pickSkippedUnreadable).toBe(0);
  });

  it('is empty when the last source is removed', () => {
    const store = makeStore();
    store.getState().addPicked([loose], 1);

    store.getState().removePickSource(store.getState().pickSources[0]?.id ?? -1);

    expect(store.getState()).toMatchObject({
      pickSources: [],
      picked: [],
      pickSkippedUnreadable: 0,
    });
  });

  it('keeps the sources when the run is cancelled', () => {
    const { runTrip } = controllableRunTrip();
    const store = makeStore({ runTrip });
    store.getState().addPicked(picked(2));
    const before = store.getState().pickSources;
    void store.getState().startTrip();

    store.getState().cancel();

    expect(store.getState().screen).toBe('pick');
    expect(store.getState().pickSources).toBe(before);
  });
});

describe('startTrip', () => {
  it('runs the pipeline with the picked files and current settings when started', () => {
    const { runTrip, last } = controllableRunTrip();
    const store = makeStore({ runTrip });
    const files = picked(3);
    store.getState().addPicked(files);
    store.getState().changeSettings({ carouselSize: 5 });

    void store.getState().startTrip();

    expect(store.getState().screen).toBe('processing');
    expect(store.getState().running).toBe(true);
    expect(last().options.picked).toEqual(files);
    expect(last().options.settings).toMatchObject({ carouselSize: 5, seed: 101 });
  });

  it('keeps progress and drafts while the run is in flight', () => {
    // prd §5: live progress and partial results
    const { runTrip, last } = controllableRunTrip();
    const store = makeStore({ runTrip });
    void store.getState().startTrip(picked(2));
    const draft = { analyzed: 1, total: 2 } as unknown as TripDraft;

    last().options.onProgress?.({ stage: 'analysis', done: 1, total: 2, fromCache: 0 });
    last().options.onDraft?.(draft);

    expect(store.getState().progress).toEqual({
      stage: 'analysis',
      done: 1,
      total: 2,
      fromCache: 0,
    });
    expect(store.getState().draft).toBe(draft);
  });

  it('opens the review with the session plan when the run succeeds', async () => {
    const { runTrip, last } = controllableRunTrip();
    const store = makeStore({ runTrip });
    const started = store.getState().startTrip(picked(2));
    const session = fakeSession({ chapters: 3 });

    last().resolve(session);
    await started;

    const state = store.getState();
    expect(state.screen).toBe('review');
    expect(state.running).toBe(false);
    expect(state.session).toBe(session);
    expect(state.applied).toBe(session.applied);
    expect(state.plan?.chapters).toHaveLength(3);
    expect(state.overrides).toBe(session.overrides);
  });

  it('does nothing when no files are picked', async () => {
    const { runTrip } = controllableRunTrip();
    const store = makeStore({ runTrip });

    await store.getState().startTrip();

    expect(runTrip).not.toHaveBeenCalled();
    expect(store.getState().screen).toBe('pick');
  });

  it('sets a blocking error when the run fails with E_NO_VALID_MEDIA', async () => {
    // prd 3.1.8
    const { runTrip, last } = controllableRunTrip();
    const store = makeStore({ runTrip });
    const started = store.getState().startTrip(picked(1));

    last().reject(new AppError('E_NO_VALID_MEDIA', 'nothing left'));
    await started;

    expect(store.getState().error?.code).toBe('E_NO_VALID_MEDIA');
    expect(store.getState().running).toBe(false);
  });

  it('sets a blocking E_OUT_OF_MEMORY error when the run runs out of memory', async () => {
    // prd §4 E_OUT_OF_MEMORY
    const { runTrip, last } = controllableRunTrip();
    const store = makeStore({ runTrip });
    const started = store.getState().startTrip(picked(1));

    last().reject(new AppError('E_OUT_OF_MEMORY', 'oom'));
    await started;

    expect(store.getState().error?.code).toBe('E_OUT_OF_MEMORY');
  });

  it('wraps an unexpected failure into E_INTERNAL with an error id when the run throws', async () => {
    // prd §4 E_INTERNAL: error id shown and logged once
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { runTrip, last } = controllableRunTrip();
    const store = makeStore({ runTrip });
    const started = store.getState().startTrip(picked(1));

    last().reject(new TypeError('boom'));
    await started;

    const error = store.getState().error;
    expect(error?.code).toBe('E_INTERNAL');
    expect(error?.details?.['errorId']).toEqual(expect.any(String));
    expect(log).toHaveBeenCalledTimes(1);
  });

  it('returns to pick without an error when the run ends with E_CANCELLED', async () => {
    const { runTrip, last } = controllableRunTrip();
    const store = makeStore({ runTrip });
    const started = store.getState().startTrip(picked(1));

    last().reject(new AppError('E_CANCELLED', 'cancelled'));
    await started;

    expect(store.getState().screen).toBe('pick');
    expect(store.getState().error).toBeNull();
  });
});

describe('cancel', () => {
  it('aborts the run, releases resources and returns to pick when cancelled', async () => {
    // prd 3.13: on cancel terminate workers (via the abort signal), revoke object URLs
    const { runTrip, last } = controllableRunTrip();
    const store = makeStore({ runTrip });
    const files = picked(2);
    const started = store.getState().startTrip(files);
    const revoke = vi.fn();
    store.getState().trackResource(revoke);

    store.getState().cancel();
    last().resolve(fakeSession());
    await started;

    const state = store.getState();
    expect(last().options.signal?.aborted).toBe(true);
    expect(revoke).toHaveBeenCalledTimes(1);
    expect(state.screen).toBe('pick');
    expect(state.session).toBeNull();
    expect(state.running).toBe(false);
    expect(state.picked).toBe(files);
  });

  it('ignores progress of a cancelled run when it arrives late', () => {
    const { runTrip, last } = controllableRunTrip();
    const store = makeStore({ runTrip });
    void store.getState().startTrip(picked(1));
    const { options } = last();

    store.getState().cancel();
    options.onProgress?.({ stage: 'plan' });
    options.onWarning?.(modelWarning('embedding'));

    expect(store.getState().progress).toBeNull();
    expect(store.getState().warnings).toEqual([]);
  });
});

describe('reportError', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('shows the blocking E_INTERNAL error with an id when a screen fails', () => {
    // prd §4 E_INTERNAL (screen render / chunk load failure, T21 review)
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const store = makeStore();

    store.getState().reportError(new Error('chunk 404'), 'screen review');

    expect(store.getState().error?.code).toBe('E_INTERNAL');
    expect(store.getState().error?.details?.errorId).toEqual(expect.any(String));
  });

  it('aborts the run in flight and releases its resources when a failure is reported', async () => {
    // prd 3.13: no workers keep running behind the banner; a late result is ignored
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { runTrip, last } = controllableRunTrip();
    const store = makeStore({ runTrip });
    const started = store.getState().startTrip(picked(1));
    const dispose = vi.fn();
    store.getState().trackResource(dispose);

    store.getState().reportError(new Error('chunk 404'), 'screen review');
    last().resolve(fakeSession());
    await started;

    expect(last().options.signal?.aborted).toBe(true);
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(store.getState().running).toBe(false);
    expect(store.getState().screen).toBe('processing');
    expect(store.getState().error?.code).toBe('E_INTERNAL');
  });

  it('keeps the first error when another failure is reported while it is shown', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const store = makeStore();
    store.getState().reportError(new Error('first'), 'screen review');
    const first = store.getState().error;

    store.getState().reportError(new Error('second'), 'screen chunk preload');

    expect(store.getState().error).toBe(first);
  });
});

describe('warnings', () => {
  it('keeps embedding and faces model warnings apart when both models fail', () => {
    // prd §4 E_MODEL_LOAD_FAILED (faces distinguished)
    const { runTrip, last } = controllableRunTrip();
    const store = makeStore({ runTrip });
    void store.getState().startTrip(picked(1));

    last().options.onWarning?.(modelWarning('clip-b32-openai'));
    last().options.onWarning?.(modelWarning('blaze-face-full-range'));
    last().options.onWarning?.(modelWarning('faces'));

    expect(store.getState().warnings.map((w) => w.key)).toEqual([
      'E_MODEL_LOAD_FAILED:embedding',
      'E_MODEL_LOAD_FAILED:faces',
    ]);
  });

  it('keeps one storage warning per reason when reported repeatedly', () => {
    // prd §4 E_STORAGE_QUOTA, details.reason
    const { runTrip, last } = controllableRunTrip();
    const store = makeStore({ runTrip });
    void store.getState().startTrip(picked(1));

    last().options.onWarning?.(storageWarning('quota'));
    last().options.onWarning?.(storageWarning('quota'));
    last().options.onWarning?.(storageWarning('blocked'));

    expect(store.getState().warnings.map((w) => w.key)).toEqual([
      'E_STORAGE_QUOTA:quota',
      'E_STORAGE_QUOTA:blocked',
    ]);
  });

  it('adds the session warnings when the run completes', async () => {
    // prd 3.1.3 E_TOO_MANY_FILES
    const { runTrip, last } = controllableRunTrip();
    const store = makeStore({ runTrip });
    const started = store.getState().startTrip(picked(1));
    const tooMany = new AppError('E_TOO_MANY_FILES', 'dropped', { details: { total: 3500 } });

    last().resolve(fakeSession({}, [tooMany]));
    await started;

    expect(store.getState().warnings).toEqual([{ key: 'E_TOO_MANY_FILES', error: tooMany }]);
  });

  it('does not show a dismissed warning again when it is reported again', async () => {
    const { runTrip, last } = controllableRunTrip();
    const store = makeStore({ runTrip });
    const started = store.getState().startTrip(picked(1));
    const warning = storageWarning('lost');
    last().options.onWarning?.(warning);

    store.getState().dismissWarning('E_STORAGE_QUOTA:lost');
    last().resolve(fakeSession({}, [warning]));
    await started;

    expect(store.getState().warnings).toEqual([]);
  });
});

describe('changeSettings', () => {
  it('stores a valid change when no trip has run yet', () => {
    const store = makeStore();
    const range = { fromWallMs: 0, toWallMs: 86_399_999 };

    const outcome = store.getState().changeSettings({ dateRange: range, look: 'film' });

    expect(outcome).toBe('rebuilt');
    expect(store.getState().settings).toMatchObject({ dateRange: range, look: 'film' });
  });

  it('reports a date validation message and keeps settings when from is after to', () => {
    // prd 2.1: dateRange from <= to
    const store = makeStore();

    const outcome = store.getState().changeSettings({ dateRange: { fromWallMs: 10, toWallMs: 5 } });

    expect(outcome).toBe('invalid');
    expect(store.getState().validation).toBe('settings.invalid.dateRange');
    expect(store.getState().settings.dateRange).toBeNull();
  });

  async function reviewedStore(deps: Partial<StoreDeps>) {
    const run = controllableRunTrip();
    const store = makeStore({ runTrip: run.runTrip, ...deps });
    const files = picked(2);
    const started = store.getState().startTrip(files);
    run.last().resolve(fakeSession());
    await started;
    return { store, run, files };
  }

  it('replaces the session without re-analysis when the rebuild succeeds', async () => {
    // prd 3.9.4
    const rebuilt = fakeSession({ settings: { carouselSize: 6 }, chapters: 2 });
    const rebuild = vi.fn((): RebuildResult => ({ kind: 'rebuilt', session: rebuilt }));
    const { store, run } = await reviewedStore({ rebuild });

    const outcome = store.getState().changeSettings({ carouselSize: 6 });

    expect(outcome).toBe('rebuilt');
    expect(rebuild).toHaveBeenCalledWith(expect.anything(), { carouselSize: 6 });
    expect(store.getState().session).toBe(rebuilt);
    expect(store.getState().settings.carouselSize).toBe(6);
    expect(store.getState().plan?.chapters).toHaveLength(2);
    expect(run.runTrip).toHaveBeenCalledTimes(1);
  });

  it('sets a validation message and keeps the session when the rebuild answers invalid', async () => {
    const rebuild = (): RebuildResult => ({ kind: 'invalid', reason: 'from after to' });
    const { store } = await reviewedStore({ rebuild });
    const before = store.getState().session;

    const outcome = store.getState().changeSettings({ dateRange: { fromWallMs: 9, toWallMs: 1 } });

    expect(outcome).toBe('invalid');
    expect(store.getState().validation).toBe('settings.invalid.dateRange');
    expect(store.getState().session).toBe(before);
    expect(store.getState().screen).toBe('review');
  });

  it('runs the pipeline again on the same files when the rebuild needs a re-ingest', async () => {
    // prd 3.9.4 + 3.1.7: a widened date range needs files that were never ingested
    const wide = { ...SETTINGS, dateRange: null, seed: 7 };
    const rebuild = (): RebuildResult => ({ kind: 'reingest', settings: wide });
    const { store, run, files } = await reviewedStore({ rebuild });

    const outcome = store.getState().changeSettings({ dateRange: null });

    expect(outcome).toBe('reingest');
    expect(run.runTrip).toHaveBeenCalledTimes(2);
    expect(run.last().options.picked).toBe(files);
    expect(run.last().options.settings).toEqual(wide);
    expect(store.getState().screen).toBe('processing');
  });

  describe('overrides across a re-ingest', () => {
    const edits: PlanOverrides = { ...EMPTY_PLAN_OVERRIDES, restored: ['a'] };
    const withOverrides = (session: TripSession, overrides: PlanOverrides): TripSession => ({
      ...session,
      overrides,
    });

    async function reingested(newSession: TripSession) {
      const run = controllableRunTrip();
      const save = vi.fn(() => Promise.resolve());
      const rebuild = (): RebuildResult => ({ kind: 'reingest', settings: SETTINGS });
      const store = makeStore({
        runTrip: run.runTrip,
        rebuild,
        withOverrides,
        saveOverrides: save,
      });
      const first = store.getState().startTrip(picked(2));
      run.last().resolve(fakeSession({ overrides: edits }));
      await first;
      store.getState().changeSettings({ dateRange: null });
      run.last().resolve(newSession);
      await vi.waitFor(() => {
        expect(store.getState().screen).toBe('review');
      });
      await store.getState().whenOverridesSaved();
      return { store, save };
    }

    it('carries the current edits into the new session when it has no stored overrides', async () => {
      // prd 2.3: regeneration keeps overrides while their items exist; prd 3.9.2 new trip key
      const { store, save } = await reingested(fakeSession());

      expect(store.getState().overrides).toEqual(edits);
      expect(save).toHaveBeenCalledWith(store.getState().session, expect.any(Function));
    });

    it('keeps the overrides stored for the new item set when there are some', async () => {
      const stored: PlanOverrides = { ...EMPTY_PLAN_OVERRIDES, clearedSuspects: ['s'] };

      const { store, save } = await reingested(fakeSession({ overrides: stored }));

      expect(store.getState().overrides).toBe(stored);
      expect(save).not.toHaveBeenCalled();
    });
  });

  it('sets a blocking error when the rebuild throws E_INTERNAL', async () => {
    const failure = new AppError('E_INTERNAL', 'bad plan', { details: { errorId: 'abcd1234' } });
    const rebuild = (): RebuildResult => {
      throw failure;
    };
    const { store } = await reviewedStore({ rebuild });

    const outcome = store.getState().changeSettings({ look: 'warm' });

    expect(outcome).toBe('failed');
    expect(store.getState().error).toBe(failure);
  });

  it('rebuilds at once and stores the format when the slide format changes', async () => {
    // prd 3.22.3: a format change rebuilds the plan immediately, overrides kept
    const rebuilt = fakeSession({ settings: { format: '1:1' } });
    const rebuild = vi.fn((): RebuildResult => ({ kind: 'rebuilt', session: rebuilt }));
    const { store } = await reviewedStore({ rebuild });

    const outcome = store.getState().changeSettings({ format: '1:1' });

    expect(outcome).toBe('rebuilt');
    expect(rebuild).toHaveBeenCalledWith(expect.anything(), { format: '1:1' });
    expect(store.getState().settings.format).toBe('1:1');
    expect(store.getState().session).toBe(rebuilt);
  });

  it('stores the format for the next run when no trip has run yet', () => {
    const store = makeStore();

    store.getState().changeSettings({ format: 'original' });

    expect(store.getState().settings.format).toBe('original');
  });

  it('rebuilds with a new seed and the same overrides when «Подобрать другие кадры» is pressed', async () => {
    // prd 3.22.6.5: new seed, overrides kept (rebuild keeps session.overrides)
    const rebuild = vi.fn((session: TripSession): RebuildResult => ({ kind: 'rebuilt', session }));
    const { store } = await reviewedStore({ rebuild });

    store.getState().rebuildNewSeed();

    expect(rebuild).toHaveBeenCalledWith(store.getState().session, { seed: 102 });
  });

  it('applies the edited values with the new seed in one rebuild when they are passed', async () => {
    // prd 3.22.6.5: «Подобрать другие кадры» with the popover's edits (overrides kept)
    const rebuild = vi.fn((session: TripSession): RebuildResult => ({ kind: 'rebuilt', session }));
    const { store } = await reviewedStore({ rebuild });

    store.getState().rebuildNewSeed({ carouselSize: 7, look: 'film' });

    expect(rebuild).toHaveBeenCalledTimes(1);
    expect(rebuild).toHaveBeenCalledWith(store.getState().session, {
      carouselSize: 7,
      look: 'film',
      seed: 102,
    });
  });
});

describe('setOverrides', () => {
  const edited: PlanOverrides = { ...EMPTY_PLAN_OVERRIDES, restored: ['a'] };

  async function reviewedStore(deps: Partial<StoreDeps>) {
    const run = controllableRunTrip();
    const store = makeStore({ runTrip: run.runTrip, ...deps });
    const started = store.getState().startTrip(picked(1));
    run.last().resolve(fakeSession());
    await started;
    return store;
  }

  const withOverrides = (session: TripSession, overrides: PlanOverrides): TripSession => ({
    ...session,
    overrides,
  });

  it('applies the edit and saves it when overrides change', async () => {
    // prd 2.3, 3.9.2
    const save = vi.fn(() => Promise.resolve());
    const store = await reviewedStore({ withOverrides, saveOverrides: save });

    store.getState().setOverrides((current) => ({ ...current, restored: ['a'] }));
    await store.getState().whenOverridesSaved();

    expect(store.getState().overrides).toEqual(edited);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith(store.getState().session, expect.any(Function));
  });

  it('saves the latest overrides last when edits come faster than saves', async () => {
    const saved: PlanOverrides[] = [];
    const save = vi.fn((session: TripSession) => {
      saved.push(session.overrides);
      return Promise.resolve();
    });
    const store = await reviewedStore({ withOverrides, saveOverrides: save });

    store.getState().setOverrides((c) => ({ ...c, restored: ['a'] }));
    store.getState().setOverrides((c) => ({ ...c, restored: ['a', 'b'] }));
    await store.getState().whenOverridesSaved();

    expect(saved.at(-1)?.restored).toEqual(['a', 'b']);
  });

  it('adds a storage warning when the save reports one', async () => {
    const save = (_: TripSession, onWarning: (w: AppError) => void) => {
      onWarning(storageWarning('unavailable'));
      return Promise.resolve();
    };
    const store = await reviewedStore({ withOverrides, saveOverrides: save });

    store.getState().setOverrides((c) => c);
    await store.getState().whenOverridesSaved();

    expect(store.getState().warnings.map((w) => w.key)).toEqual(['E_STORAGE_QUOTA:unavailable']);
  });

  it('adds an E_INTERNAL warning and keeps the edit when the save throws', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const save = () => Promise.reject(new Error('disk'));
    const store = await reviewedStore({ withOverrides, saveOverrides: save });

    store.getState().setOverrides(() => edited);
    await store.getState().whenOverridesSaved();

    expect(store.getState().warnings[0]?.error.code).toBe('E_INTERNAL');
    expect(store.getState().overrides).toEqual(edited);
    expect(store.getState().error).toBeNull();
  });

  it('sets a blocking error when the overrides are rejected', async () => {
    const failure = new AppError('E_INTERNAL', 'invalid overrides', { details: { errorId: 'x1' } });
    const store = await reviewedStore({
      withOverrides: () => {
        throw failure;
      },
    });

    store.getState().setOverrides(() => edited);

    expect(store.getState().error).toBe(failure);
  });
});

describe('navigation', () => {
  it('falls back to pick when a result screen is opened without a session', () => {
    const store = makeStore();

    store.getState().go('review');

    expect(store.getState().screen).toBe('pick');
  });

  it('opens the start page from about when no trip is open', () => {
    const store = makeStore();
    store.getState().go('about');

    store.getState().goHome();

    expect(store.getState().screen).toBe('pick');
  });

  it('keeps the analysed trip when the product name is clicked', async () => {
    const { runTrip, last } = controllableRunTrip();
    const store = makeStore({ runTrip });
    const started = store.getState().startTrip(picked(2));
    last().resolve(fakeSession());
    await started;
    const session = store.getState().session;
    store.getState().go('about');

    store.getState().goHome();

    expect(store.getState().screen).toBe('review');
    expect(store.getState().session).toBe(session);
  });
});

describe('reset', () => {
  it('clears the trip, releases resources and draws a new seed when reset', async () => {
    // prd 3.13
    const { runTrip, last } = controllableRunTrip();
    const store = makeStore({ runTrip });
    const started = store.getState().startTrip(picked(2));
    last().resolve(fakeSession());
    await started;
    const revoke = vi.fn();
    store.getState().trackResource(revoke);

    store.getState().reset();

    const state = store.getState();
    expect(revoke).toHaveBeenCalledTimes(1);
    expect(state.screen).toBe('pick');
    expect(state.session).toBeNull();
    expect(state.picked).toEqual([]);
    expect(state.settings.seed).toBe(102);
  });

  it('does not run an untracked cleanup when reset', () => {
    const store = makeStore();
    const revoke = vi.fn();
    const untrack = store.getState().trackResource(revoke);

    untrack();
    store.getState().reset();

    expect(revoke).not.toHaveBeenCalled();
  });
});

describe('selectReviewGroup', () => {
  it('stores the picked review entry when a group is selected', () => {
    // prd 3.22.6.4: one group at a time, kept in the store
    const store = makeStore();

    store.getState().selectReviewGroup('day:2');

    expect(store.getState().reviewGroup).toBe('day:2');
  });

  it('clears the picked entry when the app is reset', () => {
    const store = makeStore();
    store.getState().selectReviewGroup('day:2');

    store.getState().reset();

    expect(store.getState().reviewGroup).toBeNull();
  });
});

describe('setExporting', () => {
  it('flags a running save when the save-all dialog starts one', () => {
    // prd 3.12.3: the shell hides «О программе» and guards unload while saving
    const store = makeStore();

    store.getState().setExporting(true);

    expect(store.getState().exporting).toBe(true);
  });

  it('clears the flag when the save finishes', () => {
    const store = makeStore();
    store.getState().setExporting(true);

    store.getState().setExporting(false);

    expect(store.getState().exporting).toBe(false);
  });

  it('clears the flag when the app is reset', () => {
    const store = makeStore();
    store.getState().setExporting(true);

    store.getState().reset();

    expect(store.getState().exporting).toBe(false);
  });
});

describe('history (undo/redo)', () => {
  const withOverrides = (session: TripSession, overrides: PlanOverrides): TripSession => ({
    ...session,
    overrides,
  });
  const rebuild = (session: TripSession, change: SettingsChange): RebuildResult => ({
    kind: 'rebuilt',
    // test double: `change` never carries explicit undefined values here
    session: {
      ...session,
      settings: { ...session.settings, ...change } as TripSession['settings'],
    },
  });
  const restoredIds = (ids: ReadonlyArray<string>) => (c: PlanOverrides) => ({
    ...c,
    restored: ids,
  });

  async function reviewedStore(deps: Partial<StoreDeps> = {}) {
    const run = controllableRunTrip();
    const store = makeStore({ runTrip: run.runTrip, withOverrides, rebuild, ...deps });
    const started = store.getState().startTrip(picked(1));
    run.last().resolve(fakeSession());
    await started;
    return { store, run };
  }

  it('has nothing to undo or redo when the review opens', async () => {
    const { store } = await reviewedStore();

    expect(store.getState()).toMatchObject({ canUndo: false, canRedo: false, lastStepId: null });
  });

  it('restores the previous overrides when an overrides edit is undone', async () => {
    // prd 3.24.1.1, 3.24.1.4
    const { store } = await reviewedStore();
    store.getState().setOverrides(restoredIds(['a']));

    store.getState().undo();

    expect(store.getState().overrides).toEqual(EMPTY_PLAN_OVERRIDES);
    expect(store.getState()).toMatchObject({ canUndo: false, canRedo: true });
  });

  it('re-applies the undone overrides when redone', async () => {
    // prd 3.24.1.4: redo is symmetric
    const { store } = await reviewedStore();
    store.getState().setOverrides(restoredIds(['a']));
    store.getState().undo();

    store.getState().redo();

    expect(store.getState().overrides.restored).toEqual(['a']);
    expect(store.getState()).toMatchObject({ canUndo: true, canRedo: false });
  });

  it('saves the restored overrides in the background when a step is undone', async () => {
    // prd 3.24.1.4 + 3.9.2: same path as setOverrides
    const save = vi.fn((_: TripSession) => Promise.resolve());
    const { store } = await reviewedStore({ saveOverrides: save });
    store.getState().setOverrides(restoredIds(['a']));
    await store.getState().whenOverridesSaved();

    store.getState().undo();
    await store.getState().whenOverridesSaved();

    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls.at(-1)?.[0].overrides).toEqual(EMPTY_PLAN_OVERRIDES);
  });

  it('keeps only the latest 50 steps when more edits are made', async () => {
    // prd 3.24.1.3: HISTORY_LIMIT = 50, oldest dropped
    const { store } = await reviewedStore();
    for (let i = 1; i <= 52; i++) {
      store.getState().setOverrides(restoredIds([`i${String(i)}`]));
    }

    for (let i = 0; i < 60; i++) store.getState().undo();

    expect(store.getState().overrides.restored).toEqual(['i2']);
    expect(store.getState().canUndo).toBe(false);
  });

  it('clears the redo stack when a new step follows an undo', async () => {
    // prd 3.24.1.3
    const { store } = await reviewedStore();
    store.getState().setOverrides(restoredIds(['a']));
    store.getState().undo();

    store.getState().setOverrides(restoredIds(['b']));
    store.getState().redo();

    expect(store.getState().canRedo).toBe(false);
    expect(store.getState().overrides.restored).toEqual(['b']);
  });

  it('does not record a step when the edit returns the current overrides', async () => {
    // prd 3.24.1.2: no-op (next === current)
    const { store } = await reviewedStore();

    store.getState().setOverrides((c) => c);

    expect(store.getState().canUndo).toBe(false);
  });

  it('does not record a step when the edit is structurally unchanged', async () => {
    // prd 3.24.1.2: no-op
    const { store } = await reviewedStore();

    store.getState().setOverrides((c) => ({ ...c, restored: [...c.restored] }));

    expect(store.getState().canUndo).toBe(false);
  });

  it('does not record a step when only the trip name changes', async () => {
    // prd 3.24.1.2: tripName-only
    const { store } = await reviewedStore();

    store.getState().setOverrides((c) => ({ ...c, tripName: 'Рим' }));

    expect(store.getState().overrides.tripName).toBe('Рим');
    expect(store.getState().canUndo).toBe(false);
  });

  it('keeps the current trip name when an earlier step is undone', async () => {
    // prd 3.24.1.2: renames are not history steps, so a restore does not revert them
    const { store } = await reviewedStore();
    store.getState().setOverrides(restoredIds(['a']));
    store.getState().setOverrides((c) => ({ ...c, tripName: 'Рим' }));

    store.getState().undo();

    expect(store.getState().overrides).toEqual({ ...EMPTY_PLAN_OVERRIDES, tripName: 'Рим' });
  });

  it('rebuilds with the old format and keeps the overrides when a format change is undone', async () => {
    // prd 3.24.1.1 + 3.24.1.4: settings step restored through a rebuild, overrides kept
    const rebuildSpy = vi.fn(rebuild);
    const { store } = await reviewedStore({ rebuild: rebuildSpy });
    store.getState().setOverrides(restoredIds(['a']));
    store.getState().changeSettings({ format: '1:1' });

    store.getState().undo();

    const [restoredFrom, change] = rebuildSpy.mock.calls.at(-1) ?? [];
    expect(restoredFrom?.overrides.restored).toEqual(['a']);
    expect(change).toEqual({ format: '4:5', look: 'natural', carouselSize: 10, seed: 7 });
    expect(store.getState().settings.format).toBe('4:5');
    expect(store.getState().session?.settings.format).toBe('4:5');
    expect(store.getState().overrides.restored).toEqual(['a']);
    expect(store.getState().canRedo).toBe(true);
  });

  it('records «Подобрать другие кадры» as one step that undo reverts to the old seed', async () => {
    // prd 3.24.1.1: new seed = a rebuild-only settings step
    const { store } = await reviewedStore();
    store.getState().rebuildNewSeed();
    expect(store.getState().settings.seed).toBe(102);

    store.getState().undo();

    expect(store.getState().settings.seed).toBe(7);
    expect(store.getState().canUndo).toBe(false);
  });

  it('does not record a step when the settings do not change', async () => {
    // prd 3.24.1.2: settings equal
    const { store } = await reviewedStore();

    store.getState().changeSettings({ look: 'natural' });

    expect(store.getState().canUndo).toBe(false);
  });

  it('clears the history when the date range changes without a re-ingest', async () => {
    // prd 3.24.1.2: a date-range change clears the history
    const { store } = await reviewedStore();
    store.getState().setOverrides(restoredIds(['a']));

    store.getState().changeSettings({ dateRange: { fromWallMs: 0, toWallMs: 10 } });

    expect(store.getState()).toMatchObject({ canUndo: false, canRedo: false, lastStepId: null });
  });

  it('clears the history when the date range change needs a re-ingest', async () => {
    // prd 3.24.1.2: re-ingest = a new run
    const reingest = (): RebuildResult => ({ kind: 'reingest', settings: SETTINGS });
    const { store, run } = await reviewedStore({ rebuild: reingest });
    store.getState().setOverrides(restoredIds(['a']));

    store.getState().changeSettings({ dateRange: null });
    run.last().resolve(fakeSession());
    await vi.waitFor(() => {
      expect(store.getState().screen).toBe('review');
    });

    expect(store.getState()).toMatchObject({ canUndo: false, canRedo: false, lastStepId: null });
  });

  it('clears the history when the trip is reset', async () => {
    // prd 3.24.1.2
    const { store } = await reviewedStore();
    store.getState().setOverrides(restoredIds(['a']));

    store.getState().reset();

    expect(store.getState()).toMatchObject({ canUndo: false, canRedo: false, lastStepId: null });
  });

  it('clears the history when a new trip run starts', async () => {
    // prd 3.24.1.2: new run / new session
    const { store, run } = await reviewedStore();
    store.getState().setOverrides(restoredIds(['a']));

    const started = store.getState().startTrip(picked(2));
    run.last().resolve(fakeSession());
    await started;
    store.getState().undo();

    expect(store.getState().canUndo).toBe(false);
    expect(store.getState().overrides).toEqual(EMPTY_PLAN_OVERRIDES);
  });

  it('clears the history when the run is cancelled', async () => {
    // prd 3.24.1.2
    const { store } = await reviewedStore();
    store.getState().setOverrides(restoredIds(['a']));

    store.getState().cancel();

    expect(store.getState()).toMatchObject({ canUndo: false, canRedo: false, lastStepId: null });
  });

  it('ignores undo and redo while a save runs', async () => {
    // prd 3.24.1.5
    const { store } = await reviewedStore();
    store.getState().setOverrides(restoredIds(['a']));
    store.getState().setExporting(true);

    store.getState().undo();

    expect(store.getState().overrides.restored).toEqual(['a']);
    expect(store.getState().canUndo).toBe(true);
  });

  it('clears the undo and redo flags when an unexpected UI error is reported', async () => {
    // prd 3.24.1.2: the history is cleared with the run; the flags must not stay enabled
    const { store } = await reviewedStore();
    store.getState().setOverrides(restoredIds(['a']));
    store.getState().setOverrides(restoredIds(['a', 'b']));
    store.getState().undo();

    store.getState().reportError(new Error('render failed'), 'screen review');

    expect(store.getState().canUndo).toBe(false);
    expect(store.getState().canRedo).toBe(false);
    expect(store.getState().lastStepId).toBeNull();
  });

  it('ignores undo when no session exists', () => {
    // prd 3.24.1.5
    const store = makeStore();

    store.getState().undo();
    store.getState().redo();

    expect(store.getState()).toMatchObject({ canUndo: false, canRedo: false, session: null });
  });

  it('sets the blocking error and clears the history when a restore fails', async () => {
    // prd 3.24.1.4: a failed restore → fail path, history cleared
    const failure = new AppError('E_INTERNAL', 'bad overrides', { details: { errorId: 'h1' } });
    let calls = 0;
    const { store } = await reviewedStore({
      withOverrides: (session, overrides) => {
        calls++;
        if (calls > 1) throw failure;
        return { ...session, overrides };
      },
    });
    store.getState().setOverrides(restoredIds(['a']));

    store.getState().undo();

    expect(store.getState().error).toBe(failure);
    expect(store.getState()).toMatchObject({ canUndo: false, canRedo: false });
  });

  it('keeps the step id of the latest edit until another step is recorded or it is undone', async () => {
    // prd 3.24.1.7: the strip toast undoes only when its removal is still the latest step
    const { store } = await reviewedStore();
    store.getState().setOverrides(restoredIds(['a']));
    const removal = store.getState().lastStepId;
    store.getState().setOverrides((c) => ({ ...c, tripName: 'Рим' }));
    const afterRename = store.getState().lastStepId;
    store.getState().setOverrides(restoredIds(['a', 'b']));
    const afterNext = store.getState().lastStepId;
    store.getState().undo();

    expect(removal).toEqual(expect.any(Number));
    expect(afterRename).toBe(removal);
    expect(afterNext).not.toBe(removal);
    expect(store.getState().lastStepId).toBe(removal);
  });
});
