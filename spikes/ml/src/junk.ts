/** Junk rules (prd 3.3), evaluated in order, first match wins; plus precision/recall vs labels. */
import { JUNK, type ZsLabel } from './config';
import type { ItemRecord } from './types';

export const JUNK_LABELS = ['screenshot', 'document', 'accidental', 'dark', 'blurry'] as const;
export type JunkLabel = (typeof JUNK_LABELS)[number];
export type TrueLabel = JunkLabel | 'ok';

/** Russian display names for the owner (UI only; stored/exported values stay the English keys). */
export const LABEL_TITLE_RU: Readonly<Record<TrueLabel | 'any', string>> = {
  screenshot: 'Скриншот',
  document: 'Документ / фото текста',
  accidental: 'Случайный кадр (карман, палец, пол)',
  dark: 'Слишком тёмное',
  blurry: 'Размытое',
  ok: 'Нормальное фото (не брак)',
  any: 'Любой брак',
};

export type JunkParams = {
  readonly zs: number;
  readonly darkExposure: number;
  readonly blurrySharpnessNorm: number;
};

export const PRD_JUNK_PARAMS: JunkParams = {
  zs: JUNK.zeroShot,
  darkExposure: JUNK.darkExposure,
  blurrySharpnessNorm: JUNK.blurrySharpnessNorm,
};

/** `zs` = null → degraded mode (prd 3.2.6): zero-shot parts are skipped. */
export function classify(
  item: ItemRecord,
  zs: Readonly<Record<ZsLabel, number>> | null,
  sharpnessP95: number,
  p: JunkParams,
): JunkLabel | null {
  if ((item.isPng && !item.hasMake) || (zs && zs.screenshot >= p.zs)) return 'screenshot'; // prd 3.3.1
  if (zs && zs.document >= p.zs) return 'document'; // prd 3.3.2
  const lowExpLowColor =
    item.exposure < JUNK.accidentalExposure && item.colorfulness < JUNK.accidentalColorfulness;
  if ((zs && zs.accidental >= p.zs) || lowExpLowColor) return 'accidental'; // prd 3.3.3
  if (item.exposure < p.darkExposure) return 'dark'; // prd 3.3.4
  const sharpnessNorm = Math.min(1, item.sharpness / Math.max(1e-9, sharpnessP95)); // prd 3.3 sharpnessNorm
  const bigFace = (item.faces?.maxBoxArea ?? 0) >= JUNK.faceAreaMin;
  if (sharpnessNorm < p.blurrySharpnessNorm && !bigFace) return 'blurry'; // prd 3.3.5
  return null;
}

export type LabelScore = {
  /** all photos the rule flags at this setting */
  readonly predicted: number;
  /** of those, labelled by the owner */
  readonly labelledPredicted: number;
  readonly tpLabelled: number;
  /** tpLabelled / labelledPredicted */
  readonly precision: number | null;
  /** estimated misses (see scoreJunk) */
  readonly fnEst: number | null;
  /** labelled random samples among the not-flagged remainder */
  readonly sampled: number;
  readonly recall: number | null;
};

/**
 * Per-label precision and a stratified recall estimate (plus `any` = junk vs ok).
 * - precision = TP / labelled among the flagged photos (coverage = labelledPredicted / predicted).
 * - TP_est = precision · predicted.
 * - FN_est = (labelled misses among photos flagged by another rule; census, not extrapolated)
 *          + (labelled, NOT-sampled misses among not-flagged photos; census)
 *          + FN_sampled · |rest| / n_sampled, where rest = not-flagged photos minus that census and
 *            n_sampled = randomly sampled labelled photos in rest (`sampled` set).
 * - recall = TP_est / (TP_est + FN_est). With every flagged photo labelled this is
 *   TP_flagged / (TP_flagged + FN_sample · N_nonflagged / n_sampled).
 */
export function scoreJunk(
  predicted: ReadonlyMap<string, JunkLabel | null>,
  truth: ReadonlyMap<string, TrueLabel>,
  sampled: ReadonlySet<string>,
): Record<JunkLabel | 'any', LabelScore> {
  const out = {} as Record<JunkLabel | 'any', LabelScore>;
  for (const label of [...JUNK_LABELS, 'any'] as const) {
    const isTrue = (t: TrueLabel): boolean => (label === 'any' ? t !== 'ok' : t === label);
    let pred = 0;
    let labelledPred = 0;
    let tp = 0;
    let fnOther = 0;
    let fnCensus = 0;
    let rest = 0;
    let nSampled = 0;
    let fnSampled = 0;
    for (const [id, pr] of predicted) {
      const t = truth.get(id);
      const flagged = label === 'any' ? pr !== null : pr === label;
      if (flagged) {
        pred++;
        if (t !== undefined) {
          labelledPred++;
          if (isTrue(t)) tp++;
        }
      } else if (pr !== null) {
        if (t !== undefined && isTrue(t)) fnOther++;
      } else if (t !== undefined && !sampled.has(id)) {
        if (isTrue(t)) fnCensus++;
      } else {
        rest++;
        if (t !== undefined) {
          nSampled++;
          if (isTrue(t)) fnSampled++;
        }
      }
    }
    const precision = labelledPred ? tp / labelledPred : null;
    const tpEst = pred === 0 ? 0 : precision === null ? null : precision * pred;
    const fnRest = rest === 0 ? 0 : nSampled === 0 ? null : (fnSampled * rest) / nSampled;
    const fnEst = fnRest === null ? null : fnOther + fnCensus + fnRest;
    const recall =
      tpEst === null || fnEst === null || tpEst + fnEst === 0 ? null : tpEst / (tpEst + fnEst);
    out[label] = {
      predicted: pred,
      labelledPredicted: labelledPred,
      tpLabelled: tp,
      precision,
      fnEst,
      sampled: nSampled,
      recall,
    };
  }
  return out;
}
