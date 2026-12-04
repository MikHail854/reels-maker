/**
 * A per-file fact. Facts are aggregated across files: numbers → distribution, booleans → % true,
 * strings → counts. `null` means "not applicable" and is skipped.
 * PRIVACY: facts must never carry file names, coordinates, timestamps of the user or pixels.
 */
export type FactValue = number | boolean | string | null;
export type Facts = Record<string, FactValue>;

/** Result of one benchmark on one file (returned by the worker). */
export type FileResult = {
  ok: boolean;
  /** Main timed section in milliseconds. */
  ms: number;
  /** Bytes processed (file size by default), used for MB/s. */
  bytes: number;
  /** Optional sub-group, e.g. the video codec (`mov/hevc`). Defaults to the file kind. */
  group?: string;
  /** Short error category (`DOMException:EncodingError: ...`), already sanitized. */
  error?: string;
  facts: Facts;
};

export type Dist = {
  n: number;
  p50: number;
  p95: number;
  max: number;
  mean: number;
  total: number;
};

export type FactAgg =
  | { kind: 'num'; dist: Dist }
  | { kind: 'bool'; n: number; truePct: number }
  | { kind: 'str'; n: number; counts: Record<string, number> };

export type BenchSummary = {
  bench: string;
  group: string;
  n: number;
  ok: number;
  failed: number;
  okPct: number;
  errors: Record<string, number>;
  ms: Dist;
  /** Wall-clock time of the whole bench for this group's files (shared across groups of a bench). */
  wallMs: number;
  /** Wall-clock files/s of the whole bench (ALL groups together) at the configured worker count. */
  benchFilesPerSec: number;
  /** Wall-clock MB/s of the whole bench (ALL groups together). */
  benchMbPerSec: number;
  /** Per-group throughput estimate: workers × 1000 / mean ok ms of this group. */
  estFilesPerSec: number;
  facts: Record<string, FactAgg>;
};

export type MemorySample = {
  phase: string;
  /** Peak `performance.memory.usedJSHeapSize` of the main thread during the phase (Chromium only). */
  mainHeapPeakMB: number | null;
  /** `performance.measureUserAgentSpecificMemory()` at the end of the phase (whole page incl. workers). */
  uaMemoryMB: number | null;
  note: string;
};

export type PhaseTiming = { phase: string; wallMs: number; files: number; workers: number };

export type Extra = Record<string, FactValue>;
