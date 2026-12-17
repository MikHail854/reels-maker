/**
 * App state (Zustand, reels-conventions §5): screen routing, request settings, the trip run and its
 * session, overrides, errors and warnings. Media work happens in `src/pipeline/*`; this store only
 * orchestrates it. Create one with {@link createAppStore} (tests inject fake {@link StoreDeps});
 * the app uses the {@link appStore} singleton through {@link useApp}.
 *
 * State (see {@link AppState}):
 * - `screen` + `go(screen)` / `goHome()`: routing (`review`/`excluded` need a session, else
 *   `pick`; `unsupported` is final).
 * - `pickSources` and the flat `picked` derived from it (+ `pickSkippedUnreadable`): the files of
 *   the next / current run (prd 3.1.1); picks accumulate (prd 3.27).
 * - `settings`: request settings (prd 2.1) — always valid; an invalid change sets `validation`
 *   (a dictionary key) and leaves `settings` unchanged.
 * - `running`, `progress`, `draft`: the run in flight (prd §5: live progress, partial results).
 * - `exporting`: a save is running (set by the save-all dialog and the per-carousel save; the
 *   header hides «О программе» and the page asks before unloading, prd 3.12.3).
 * - `session`, `applied` (effective plan + `skipCarousels`), `plan` (= `applied.plan`),
 *   `overrides` (prd 2.3).
 * - `reviewGroup`: the review entry picked in the sidebar / chips (prd 3.22.6.2–6.4: a day group
 *   key, `SUMMARY_KEY` or a section: `all` / `reels`); `null` = the default (all carousels). The
 *   screen falls back to the default when the picked group no longer exists; cleared with the trip.
 * - `canUndo`, `canRedo`, `lastStepId`: the session-only edit history (prd 3.24.1, see `undo`).
 * - `error`: blocking AppError (prd §4; `E_INTERNAL` carries `details.errorId`); `warnings`:
 *   deduplicated warnings (`E_TOO_MANY_FILES`, `E_MODEL_LOAD_FAILED` embedding/faces,
 *   `E_STORAGE_QUOTA` per reason, `E_INTERNAL` of a failed overrides save).
 *
 * Actions: `addPicked`, `removePickSource`, `clearPicked`, `beginPickReading`, `startTrip`, `cancel`, `changeSettings`, `rebuildNewSeed`, `setOverrides`,
 * `whenOverridesSaved`, `dismissWarning`, `clearValidation`, `trackResource`, `setExporting`,
 * `selectReviewGroup`, `undo`, `redo`, `reset`.
 *
 * Components select minimal slices; with Zustand 5 a selector must not build new objects/arrays
 * on every call (use `useShallow` for tuples).
 */
import {
  type AppError,
  type AppliedPlan,
  CAROUSEL_SIZE_DEFAULT,
  type DateRange,
  EMPTY_PLAN_OVERRIDES,
  isAppError,
  type Look,
  type PlanOverrides,
  resetIdentityMemo,
  SLIDE_FORMAT_DEFAULT,
  type SlideFormat,
  type TripPlan,
  tripSettingsSchema,
} from '@trip-pack/core';
import { type EssentialFeature, missingEssentials, type PickedFile } from '@trip-pack/media-web';
import { useStore } from 'zustand';
import { createStore, type StoreApi } from 'zustand/vanilla';

import { reportRunError } from '../pipeline/errors';
import {
  randomSeed,
  rebuild,
  type RebuildResult,
  saveOverrides,
  type SettingsChange,
  withOverrides,
} from '../pipeline/rebuild';
import type { RunTripOptions, TripDraft, TripProgress } from '../pipeline/runTrip';
import type { TripSession } from '../pipeline/session';
import { warningKey } from './errorKinds';
import {
  clear as clearHistory,
  type HistoryMove,
  type HistoryState,
  push as pushHistory,
  redo as redoHistory,
  sameData,
  topStepId,
  undo as undoHistory,
} from './history';
import { addToSources, filesOfSources, type PickSource, removeSource } from './pickSources';
import { throttleProgress } from './progress';
import type { MessageKey } from './i18n/ru';

/** App screens (T20). */
export type Screen = 'unsupported' | 'pick' | 'processing' | 'review' | 'excluded' | 'about';

/** Screens that show a trip result and need a session. */
const SESSION_SCREENS: ReadonlySet<Screen> = new Set(['review', 'excluded']);

/** Request settings (prd 2.1): always valid. */
export type RequestSettings = {
  readonly dateRange: DateRange | null;
  /** 3..20 (prd 2.1). */
  readonly carouselSize: number;
  readonly look: Look;
  /** Slide format (prd 3.22.3); a change rebuilds the plan at once. */
  readonly format: SlideFormat;
  /** uint32 (prd 2.1). */
  readonly seed: number;
};

/** Settings a history step restores (prd 3.24.1.1: rebuild-only settings, not `dateRange`). */
export type HistorySettings = Pick<RequestSettings, 'format' | 'look' | 'carouselSize' | 'seed'>;

/** A history snapshot (prd 3.24.1.1): the full review state on one side of a step. */
export type HistorySnapshot = {
  readonly overrides: PlanOverrides;
  readonly settings: HistorySettings;
};

/** A deduplicated warning (see `warningKey`). */
export type WarningEntry = { readonly key: string; readonly error: AppError };

/** Outcome of `changeSettings`: `rebuilt` also covers a change stored before any run. */
export type SettingsOutcome = 'rebuilt' | 'reingest' | 'invalid' | 'failed';

/** Injectable dependencies (tests fake them; defaults are the real pipeline). */
export type StoreDeps = {
  readonly runTrip: (options: RunTripOptions) => Promise<TripSession>;
  readonly rebuild: (session: TripSession, change: SettingsChange) => RebuildResult;
  readonly withOverrides: (session: TripSession, overrides: PlanOverrides) => TripSession;
  readonly saveOverrides: (
    session: TripSession,
    onWarning: (warning: AppError) => void,
  ) => Promise<void>;
  readonly randomSeed: () => number;
  /** Essential browser APIs that are missing (prd §4 `E_UNSUPPORTED_BROWSER`). */
  readonly missingEssentials: () => ReadonlyArray<EssentialFeature>;
};

/** Real pipeline dependencies. */
export const DEFAULT_STORE_DEPS: StoreDeps = {
  // Lazy: ingest + analysis orchestration (exifr, mediabunny, worker clients) load on the first
  // run, not with the pick screen (T21: main bundle size).
  runTrip: async (options) => (await import('../pipeline/runTrip')).runTrip(options),
  rebuild,
  withOverrides,
  saveOverrides: (session, onWarning) => saveOverrides(session, { onWarning }),
  randomSeed,
  missingEssentials: () => missingEssentials(),
};

/** State of the app store (see the module comment). */
export type AppState = {
  readonly screen: Screen;
  readonly missing: ReadonlyArray<EssentialFeature>;
  readonly pickSources: ReadonlyArray<PickSource>;
  /** All files of `pickSources`. */
  readonly picked: ReadonlyArray<PickedFile>;
  /** Unreadable files/folders of the latest pick; 0 after a source is removed. */
  readonly pickSkippedUnreadable: number;
  /** Drops being read; kept here because a read outlives the pick screen («О программе»). */
  readonly pickReading: number;
  readonly settings: RequestSettings;
  readonly validation: MessageKey | null;
  readonly running: boolean;
  readonly progress: TripProgress | null;
  readonly draft: TripDraft | null;
  /** A save is in flight (save-all dialog or a per-carousel save, prd 3.22.7). */
  readonly exporting: boolean;
  readonly session: TripSession | null;
  readonly applied: AppliedPlan | null;
  /** Effective plan (overrides applied) = `applied.plan`. */
  readonly plan: TripPlan | null;
  readonly overrides: PlanOverrides;
  readonly error: AppError | null;
  readonly warnings: ReadonlyArray<WarningEntry>;
  /** Review entry or section picked in the sidebar; null = all carousels (prd 3.22.6.4). */
  readonly reviewGroup: string | null;
  /** prd 3.24.1.5: an undo step exists (always false without a session). */
  readonly canUndo: boolean;
  /** prd 3.24.1.5: a redo step exists. */
  readonly canRedo: boolean;
  /**
   * Id of the history step `undo()` would revert (null: none). Ids grow monotonically per
   * recorded step and stay with the step across undo/redo, so a caller that read `lastStepId`
   * right after its own edit can tell whether that edit is still the latest step (strip toast
   * «Вернуть», prd 3.24.1.7): `get().lastStepId === seen` → `undo()` reverts exactly that edit.
   * When the edit was not recorded (no-op, tripName-only) the id is unchanged, so compare it
   * with the id read before the edit as well.
   */
  readonly lastStepId: number | null;
};

/** Actions of the app store. */
export type AppActions = {
  go: (screen: Screen) => void;
  /** Start page; the review of the open trip when there is one, so its analysis is kept. */
  goHome: () => void;
  /** Adds files to the selection (prd 3.27.1); returns how many of them were new. */
  addPicked: (files: ReadonlyArray<PickedFile>, skippedUnreadable?: number) => number;
  /** Removes one source with its files (prd 3.27.2). */
  removePickSource: (id: number) => void;
  clearPicked: () => void;
  /** Marks a drop as being read (no run starts meanwhile); call the result once when it ends. */
  beginPickReading: () => () => void;
  /** Runs the pipeline on `picked` (default: the stored selection) with the current settings. */
  startTrip: (picked?: ReadonlyArray<PickedFile>) => Promise<void>;
  /** Aborts the run (workers terminated by the pipeline), releases resources → `pick`. */
  cancel: () => void;
  /** prd 3.9.4: rebuild without re-analysis; `reingest` starts a new run (same files). */
  changeSettings: (change: SettingsChange) => SettingsOutcome;
  /**
   * «Подобрать другие кадры» (prd 3.22.6.5, the former «Пересобрать» of 3.11.4): new seed,
   * overrides kept; `change` (the popover's edited values) is applied in the same rebuild.
   */
  rebuildNewSeed: (change?: SettingsChange) => SettingsOutcome;
  /** Applies an overrides edit (prd 2.3) and saves it in the background (prd 3.9.2). */
  setOverrides: (updater: (current: PlanOverrides) => PlanOverrides) => void;
  /** Resolves when every queued overrides save has finished. */
  whenOverridesSaved: () => Promise<void>;
  dismissWarning: (key: string) => void;
  clearValidation: () => void;
  /** Registers a cleanup (object URL revoke, decoder dispose) run on cancel / reset / new run. */
  trackResource: (dispose: () => void) => () => void;
  /** Marks a save as running / finished (save run start / `finally`). */
  setExporting: (exporting: boolean) => void;
  /** Picks the review entry shown in the main area (prd 3.22.6.4). */
  selectReviewGroup: (key: string) => void;
  /**
   * prd 3.24.1.4: restores the state before the latest step (overrides applied + saved in the
   * background; the plan rebuilt when the settings differ). No-op while `exporting`, without a
   * session or with nothing to undo. Never records a step; a failed restore → blocking error,
   * history cleared.
   */
  undo: () => void;
  /** prd 3.24.1.4: re-applies the last undone step; symmetric to `undo`. */
  redo: () => void;
  /** Back to `pick` with nothing selected; everything released (prd 3.13). */
  reset: () => void;
  /**
   * Reports an unexpected UI failure (screen render error, failed screen chunk) as the blocking
   * §4 error (`E_INTERNAL` with an id, logged once); a run in flight is aborted and its resources
   * released first (prd 3.13). Ignored while an error is already shown.
   */
  reportError: (error: unknown, context: string) => void;
};

/** The whole store. */
export type AppStore = AppState & AppActions;

function initialSettings(seed: number): RequestSettings {
  return {
    dateRange: null,
    carouselSize: CAROUSEL_SIZE_DEFAULT,
    look: 'natural',
    format: SLIDE_FORMAT_DEFAULT, // prd 3.22.3
    seed,
  };
}

/** Empty selection of the pick screen. */
const NO_FILES: Pick<AppState, 'pickSources' | 'picked' | 'pickSkippedUnreadable'> = {
  pickSources: [],
  picked: [],
  pickSkippedUnreadable: 0,
};

/** Empty run / result part of the state. */
const NO_RUN = {
  running: false,
  progress: null,
  draft: null,
  exporting: false,
  session: null,
  applied: null,
  plan: null,
  overrides: EMPTY_PLAN_OVERRIDES,
  error: null,
  warnings: [],
  validation: null,
  reviewGroup: null,
  canUndo: false,
  canRedo: false,
  lastStepId: null,
} as const satisfies Partial<AppState>;

function sessionState(session: TripSession) {
  return {
    session,
    applied: session.applied,
    plan: session.applied.plan,
    overrides: session.overrides,
    settings: {
      dateRange: session.settings.dateRange,
      carouselSize: session.settings.carouselSize,
      look: session.settings.look,
      format: session.settings.format,
      seed: session.settings.seed,
    },
  };
}

/** True when `o` holds no user edit. */
function isEmptyOverrides(o: PlanOverrides): boolean {
  return (
    Object.keys(o.carousels).length === 0 &&
    o.restored.length === 0 &&
    o.clearedSuspects.length === 0 &&
    o.confirmedSuspects.length === 0 &&
    o.tripName === undefined
  );
}

function historySettings(settings: HistorySettings): HistorySettings {
  return {
    format: settings.format,
    look: settings.look,
    carouselSize: settings.carouselSize,
    seed: settings.seed,
  };
}

function snapshotOf(session: TripSession): HistorySnapshot {
  return { overrides: session.overrides, settings: historySettings(session.settings) };
}

function sameRange(a: DateRange | null, b: DateRange | null): boolean {
  if (a === null || b === null) return a === b;
  return a.fromWallMs === b.fromWallMs && a.toWallMs === b.toWallMs;
}

/** `overrides` with `tripName` set to `tripName` (omitted when undefined). */
function withTripName(overrides: PlanOverrides, tripName: string | undefined): PlanOverrides {
  const { tripName: _ignored, ...rest } = overrides;
  return tripName === undefined ? rest : { ...rest, tripName };
}

function invalidKey(change: SettingsChange): MessageKey {
  if (change.dateRange !== undefined) return 'settings.invalid.dateRange';
  if (change.carouselSize !== undefined) return 'settings.invalid.carouselSize';
  return 'settings.invalid';
}

/** Creates an app store; `deps` override the real pipeline (tests). */
export function createAppStore(deps: Partial<StoreDeps> = {}): StoreApi<AppStore> {
  const d: StoreDeps = { ...DEFAULT_STORE_DEPS, ...deps };
  let controller: AbortController | null = null;
  let runId = 0;
  const resources = new Set<() => void>();
  let dismissed = new Set<string>();
  let pendingSave: TripSession | null = null;
  let saving: Promise<void> | null = null;
  let history: HistoryState<HistorySnapshot> = clearHistory();
  let stepSeq = 0;

  return createStore<AppStore>()((set, get) => {
    const missing = d.missingEssentials();

    function addWarning(error: AppError): void {
      const key = warningKey(error);
      if (dismissed.has(key) || get().warnings.some((w) => w.key === key)) return;
      set({ warnings: [...get().warnings, { key, error }] });
    }

    function releaseResources(): void {
      const disposers = [...resources];
      resources.clear();
      for (const dispose of disposers) {
        try {
          dispose();
        } catch (error) {
          reportRunError(error, 'resource release'); // logged once; release continues
        }
      }
    }

    /**
     * Aborts the run in flight (its late result is ignored), releases resources and drops core's
     * memoised face clustering of the previous trip.
     */
    function stopRun(): void {
      runId++;
      controller?.abort();
      controller = null;
      releaseResources();
      resetIdentityMemo(); // prd 3.16.3: drop the last trip's face clustering (identity vectors)
      dismissed = new Set();
      history = clearHistory(); // prd 3.24.1.2: new run, cancel, reset
    }

    /** Replaces the history; returns the matching state slice. */
    function historyState(next: HistoryState<HistorySnapshot>) {
      history = next;
      return {
        canUndo: next.past.length > 0,
        canRedo: next.future.length > 0,
        lastStepId: topStepId(next),
      };
    }

    /** Records a step whose previous state is `previous` (prd 3.24.1.1, 1.3). */
    function recordStep(previous: HistorySnapshot) {
      stepSeq++;
      return historyState(pushHistory(history, previous, stepSeq));
    }

    /** prd 3.24.1.2: a no-op or a `tripName`-only change is not recorded. */
    function recordsOverrides(current: PlanOverrides, next: PlanOverrides): boolean {
      if (next === current) return false;
      return !sameData(withTripName(next, undefined), withTripName(current, undefined));
    }

    /** History slice after a rebuilt settings change (prd 3.24.1.1–1.2). */
    function settingsStep(before: TripSession, after: TripSession) {
      if (!sameRange(before.settings.dateRange, after.settings.dateRange)) {
        return historyState(clearHistory()); // prd 3.24.1.2: a date-range change clears it
      }
      const previous = snapshotOf(before);
      if (sameData(previous.settings, historySettings(after.settings))) return {};
      return recordStep(previous);
    }

    function fail(error: unknown, context: string): void {
      set({ error: reportRunError(error, context), running: false });
    }

    /** Saves queued overrides one at a time; the latest edit wins (prd 3.9.2). */
    async function drainSaves(): Promise<void> {
      await Promise.resolve(); // `saving` is assigned before the loop can finish
      while (pendingSave !== null) {
        const session = pendingSave;
        pendingSave = null;
        try {
          await d.saveOverrides(session, addWarning);
        } catch (error) {
          addWarning(reportRunError(error, 'overrides save')); // edits stay in memory
        }
      }
      saving = null;
    }

    /**
     * A re-ingest (widened date range) changes the item set and so the overrides key (prd 3.9.2):
     * the new session's stored overrides win when present, else the current edits carry over —
     * prd 2.3: regeneration keeps overrides while their items exist (the core applier ignores
     * entries of missing items). Carried overrides are saved under the new key.
     */
    function carryOverrides(session: TripSession, carried: PlanOverrides | null): TripSession {
      if (carried === null || isEmptyOverrides(carried) || !isEmptyOverrides(session.overrides)) {
        return session;
      }
      const next = d.withOverrides(session, carried);
      pendingSave = next;
      saving ??= drainSaves();
      return next;
    }

    async function startTrip(
      pickedArg?: ReadonlyArray<PickedFile>,
      carried: PlanOverrides | null = null,
    ): Promise<void> {
      if (get().screen === 'unsupported') return;
      const picked = pickedArg ?? get().picked;
      if (picked.length === 0) return;
      stopRun();
      const id = runId;
      const run = new AbortController();
      controller = run;
      if (pickedArg !== undefined) set({ pickSources: addToSources([], pickedArg) });
      set({ ...NO_RUN, picked, screen: 'processing', running: true });
      const progress = throttleProgress((p) => {
        if (id === runId) set({ progress: p });
      });
      try {
        const ran = await d.runTrip({
          picked,
          settings: get().settings,
          signal: run.signal,
          onProgress: progress.push,
          onDraft: (draft) => {
            if (id === runId) set({ draft });
          },
          onWarning: (warning) => {
            if (id === runId) addWarning(warning);
          },
        });
        progress.cancel();
        if (id !== runId) return;
        controller = null;
        const session = carryOverrides(ran, carried);
        session.warnings.forEach(addWarning);
        set({ ...sessionState(session), running: false, progress: null, screen: 'review' });
      } catch (error) {
        progress.cancel();
        if (id !== runId) return; // cancelled or superseded: already handled
        controller = null;
        if (isAppError(error) && error.code === 'E_CANCELLED') {
          set({ ...NO_RUN, screen: 'pick' });
          return;
        }
        fail(error, 'trip run');
      }
    }

    function changeSettings(change: SettingsChange): SettingsOutcome {
      const { session, settings } = get();
      if (session === null) {
        const parsed = tripSettingsSchema.safeParse({ ...settings, ...change });
        if (!parsed.success) {
          set({ validation: invalidKey(change) });
          return 'invalid';
        }
        set({ settings: parsed.data, validation: null });
        return 'rebuilt';
      }
      let result: RebuildResult;
      try {
        result = d.rebuild(session, change);
      } catch (error) {
        fail(error, 'plan rebuild');
        return 'failed';
      }
      if (result.kind === 'invalid') {
        set({ validation: invalidKey(change) });
        return 'invalid';
      }
      if (result.kind === 'reingest') {
        set({ settings: result.settings, validation: null });
        void startTrip(undefined, session.overrides);
        return 'reingest';
      }
      set({
        ...sessionState(result.session),
        ...settingsStep(session, result.session),
        validation: null,
      });
      return 'rebuilt';
    }

    function setOverrides(updater: (current: PlanOverrides) => PlanOverrides): void {
      const { session } = get();
      if (session === null) return;
      let next: TripSession;
      let overrides: PlanOverrides;
      try {
        overrides = updater(session.overrides);
        next = d.withOverrides(session, overrides);
      } catch (error) {
        fail(error, 'overrides');
        return;
      }
      const step = recordsOverrides(session.overrides, overrides)
        ? recordStep(snapshotOf(session))
        : {};
      set({ ...sessionState(next), ...step });
      pendingSave = next;
      saving ??= drainSaves();
    }

    /**
     * Applies a history snapshot (prd 3.24.1.4). The current `tripName` is kept: renames are not
     * history steps (prd 3.24.1.2), so a restore must not silently revert one. The settings are
     * restored through `d.rebuild` on the session carrying the target overrides (one plan build).
     */
    function restoreSnapshot(session: TripSession, target: HistorySnapshot): TripSession {
      const named = withTripName(target.overrides, session.overrides.tripName);
      const overrides = sameData(named, session.overrides) ? session.overrides : named;
      if (sameData(target.settings, historySettings(session.settings))) {
        return d.withOverrides(session, overrides);
      }
      const result = d.rebuild({ ...session, overrides }, historySettings(target.settings));
      if (result.kind !== 'rebuilt') {
        throw new Error(`history restore: rebuild answered ${result.kind}`);
      }
      return result.session;
    }

    /** Shared body of `undo` / `redo`; never records a step (prd 3.24.1.4). */
    function moveHistory(
      move: (
        state: HistoryState<HistorySnapshot>,
        current: HistorySnapshot,
      ) => HistoryMove<HistorySnapshot> | null,
    ): void {
      const { session, exporting } = get();
      if (session === null || exporting) return; // prd 3.24.1.5
      const moved = move(history, snapshotOf(session));
      if (moved === null) return;
      let next: TripSession;
      try {
        next = restoreSnapshot(session, moved.restore);
      } catch (error) {
        set(historyState(clearHistory())); // prd 3.24.1.4: a failed restore clears the history
        fail(error, 'history restore');
        return;
      }
      set({ ...sessionState(next), ...historyState(moved.state), validation: null });
      if (next.overrides !== session.overrides) {
        pendingSave = next; // prd 3.9.2: saved in the background like any edit
        saving ??= drainSaves();
      }
    }

    function go(screen: Screen): void {
      const { screen: current, session } = get();
      if (current === 'unsupported' || screen === 'unsupported' || screen === current) return;
      const target = SESSION_SCREENS.has(screen) && session === null ? 'pick' : screen;
      set({ screen: target });
    }

    return {
      ...NO_RUN,
      screen: missing.length > 0 ? 'unsupported' : 'pick',
      missing,
      ...NO_FILES,
      pickReading: 0,
      settings: initialSettings(d.randomSeed()),
      go,
      goHome: () => {
        go(get().session === null ? 'pick' : 'review');
      },
      addPicked: (files, skippedUnreadable = 0) => {
        const { pickSources, picked } = get();
        const next = addToSources(pickSources, files);
        const all = next === pickSources ? picked : filesOfSources(next);
        set({ pickSources: next, picked: all, pickSkippedUnreadable: skippedUnreadable });
        return all.length - picked.length;
      },
      removePickSource: (id) => {
        const next = removeSource(get().pickSources, id);
        set({ ...NO_FILES, pickSources: next, picked: filesOfSources(next) });
      },
      clearPicked: () => {
        set(NO_FILES);
      },
      beginPickReading: () => {
        set({ pickReading: get().pickReading + 1 });
        return () => {
          set({ pickReading: get().pickReading - 1 });
        };
      },
      startTrip: (picked) => startTrip(picked),
      cancel: () => {
        stopRun();
        set({ ...NO_RUN, screen: 'pick' });
      },
      changeSettings,
      rebuildNewSeed: (change = {}) => changeSettings({ ...change, seed: d.randomSeed() }),
      setOverrides,
      whenOverridesSaved: () => saving ?? Promise.resolve(),
      dismissWarning: (key) => {
        dismissed.add(key);
        set({ warnings: get().warnings.filter((w) => w.key !== key) });
      },
      clearValidation: () => {
        set({ validation: null });
      },
      trackResource: (dispose) => {
        resources.add(dispose);
        return () => {
          resources.delete(dispose);
        };
      },
      setExporting: (exporting) => {
        if (get().exporting !== exporting) set({ exporting });
      },
      undo: () => {
        moveHistory(undoHistory);
      },
      redo: () => {
        moveHistory(redoHistory);
      },
      selectReviewGroup: (key) => {
        if (get().reviewGroup !== key) set({ reviewGroup: key });
      },
      reportError: (error, context) => {
        if (get().error !== null) return;
        stopRun();
        set(historyState(clearHistory())); // the session stays: drop stale undo/redo flags
        fail(error, context);
      },
      reset: () => {
        if (get().screen === 'unsupported') return;
        stopRun();
        set({
          ...NO_RUN,
          screen: 'pick',
          ...NO_FILES,
          settings: initialSettings(d.randomSeed()),
        });
      },
    };
  });
}

/** The app's store. */
export const appStore = createAppStore();

/** React hook over {@link appStore}; select minimal slices. */
export function useApp<T>(selector: (state: AppStore) => T): T {
  return useStore(appStore, selector);
}
