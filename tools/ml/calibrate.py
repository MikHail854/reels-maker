"""T3 offline calibration from the spike export (spikes/ml "5 · Export", schema trip-pack/t3-calibration@1).

Usage:
    tools/ml/.venv/Scripts/python -I tools/ml/calibrate.py <export.json> <report.md>

Writes a Markdown report of AGGREGATES ONLY (counts, rates, thresholds, distributions): no item ids,
no per-photo rows. Stdlib only. Definitions mirror the spike code:
- prd 3.4 rule (spikes/ml/src/dups.ts `components`): pair within window AND (cos >= T_cos OR ham <= T_ham),
  a disabled criterion (None) is dropped; groups = connected components (union-find).
- pair truth = same labelled cluster; unlabelled reviewed photos are singletons (dups.ts `scoreDups`).
- junk rules in prd 3.3 order (junk.ts `classify`), stratified recall estimate (junk.ts `scoreJunk`).
"""

from __future__ import annotations

import json
import math
import statistics
import sys
from collections import Counter, defaultdict
from dataclasses import dataclass

# prd 3.4 current values (spikes/ml/src/config.ts DUPS)
PRD_DUP = (120.0, 0.93, 8)
WINDOWS = [60.0, 120.0, 300.0]  # 300 s = the export's candidate window (MAX_WINDOW), i.e. "∞"
COSINES = [round(0.80 + 0.01 * i, 2) for i in range(18)]  # 0.80 … 0.97
HAMMINGS = [6, 8, 10, 12, 14, 16]
TIME_GAPS = [2.0, 5.0, 10.0, 20.0, 30.0, 60.0, 120.0, 300.0]
P_TARGET = 0.95

# prd 3.3 (spikes/ml/src/config.ts JUNK)
JUNK = dict(
    zs=0.6,
    accidental_exposure=0.1,
    accidental_colorfulness=0.05,
    dark=0.15,
    blurry=0.12,
    face_area_min=0.05,
)
ZS_SWEEP = [0.5, 0.6, 0.7]
DARK_SWEEP = [0.1, 0.15, 0.2]
BLURRY_SWEEP = [0.08, 0.12, 0.16]
JUNK_LABELS = ["screenshot", "document", "accidental", "dark", "blurry"]
# Swept thresholds (dark, blurry) are only worth moving with enough labelled examples of the class.
THRESHOLD_LABELS = ["blurry", "dark"]
MIN_THRESHOLD_LABELS = 5

LICENCES = {
    "clip-b32-openai": "MIT; card: 'deployed use out of scope' (non-binding, needs sign-off); only model with an aesthetic head (LAION V1)",
    "clip-b32-laion2b": "MIT; same card caveat; no aesthetic head",
    "siglip-b16-224": "Apache-2.0; no caveat; no aesthetic head; 2.4-6.4x slower",
}

# Degeneracy checks for an embedding model on the candidate pairs.
MIN_COS_SPREAD = 0.05  # p95 - p5 of pair cosine; a working CLIP on a trip spans ~0.5..1.0
MIN_ZS_STD = 0.01  # std over photos of the top zero-shot label probability
# Physical bursts (<= 2 s apart, dHash <= 6: same framing) must embed almost identically.
BURST_DT_SEC = 2.0
BURST_HAM = 6
MIN_BURST_COS = 0.93  # median cosine over burst pairs; a working CLIP gives > 0.95
SCENE_SPAN_SEC = 30.0  # labelled clusters spanning more than this are treated as "scene-like"


# ----------------------------------------------------------------------------- helpers


def fmt(x: float | None, nd: int = 2) -> str:
    return "—" if x is None else f"{x:.{nd}f}"


def pct(x: float | None) -> str:
    return "—" if x is None else f"{100 * x:.0f}%"


def quantiles(vals: list[float], qs=(0.0, 0.05, 0.25, 0.5, 0.75, 0.95, 1.0)) -> list[float]:
    s = sorted(vals)
    if not s:
        return []
    return [percentile(s, q, presorted=True) for q in qs]


def percentile(vals: list[float], p: float, presorted: bool = False) -> float:
    """Same linear interpolation as spikes/ml/src/imageMetrics.ts `percentile`."""
    s = vals if presorted else sorted(vals)
    if not s:
        return 0.0
    idx = (len(s) - 1) * p
    lo, hi = math.floor(idx), math.ceil(idx)
    return s[lo] + (s[hi] - s[lo]) * (idx - lo)


def qrow(vals: list[float], nd: int = 3) -> str:
    return " / ".join(fmt(v, nd) for v in quantiles(vals))


def auc(pos: list[float], neg: list[float]) -> float | None:
    """P(score_pos > score_neg) with ties = 0.5 (Mann-Whitney)."""
    if not pos or not neg:
        return None
    allv = sorted([(v, 1) for v in pos] + [(v, 0) for v in neg])
    rank_sum, i = 0.0, 0
    while i < len(allv):
        j = i
        while j < len(allv) and allv[j][0] == allv[i][0]:
            j += 1
        avg = (i + 1 + j) / 2
        rank_sum += avg * sum(1 for k in range(i, j) if allv[k][1] == 1)
        i = j
    return (rank_sum - len(pos) * (len(pos) + 1) / 2) / (len(pos) * len(neg))


def wilson(k: int, n: int, z: float = 1.96) -> tuple[float, float] | None:
    if n == 0:
        return None
    p = k / n
    d = 1 + z * z / n
    c = (p + z * z / (2 * n)) / d
    h = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d
    return max(0.0, c - h), min(1.0, c + h)


def pairs_of(n: int) -> int:
    return n * (n - 1) // 2


# ----------------------------------------------------------------------------- data


@dataclass
class Pair:
    a: int
    b: int
    dt: float
    ham: int
    cos: dict[str, float]


@dataclass
class Data:
    models: list[str]
    items: list[dict]
    ids: list[str]
    pairs: list[Pair]
    truth: list[str]  # true cluster key per item (singleton key if unlabelled)
    reviewed: list[bool]
    labelled_cluster: list[str | None]
    # model key -> {"ep": ..., "requestedEps": ..., "blockedWebGpu": ...}; absent in exports before ANALYSIS_VERSION 3
    emb_runs: dict[str, dict]
    analysis_version: int


def load(path: str) -> Data:
    with open(path, encoding="utf-8") as f:
        d = json.load(f)
    if d.get("schema") != "trip-pack/t3-calibration@1":
        raise SystemExit(f"unexpected schema: {d.get('schema')}")
    items = d["items"]
    ids = [it["id"] for it in items]
    index = {h: i for i, h in enumerate(ids)}
    clusters = d["dupLabels"]["clusters"]
    reviewed_set = set(d["dupLabels"]["reviewed"])
    pairs = [
        Pair(index[p["a"]], index[p["b"]], float(p["dtSec"]), int(p["ham"]), p["cos"])
        for p in d["dupPairs"]
        if p["a"] in index and p["b"] in index
    ]
    labelled = [clusters.get(h) for h in ids]
    truth = [c if c is not None else f"self:{i}" for i, c in enumerate(labelled)]
    return Data(d["models"], items, ids, pairs, truth, [h in reviewed_set for h in ids], labelled,
                d.get("embRuns", {}), int(d.get("analysisVersion", 0)))


def is_pos(data: Data, p: Pair) -> bool:
    return data.truth[p.a] == data.truth[p.b]


# ----------------------------------------------------------------------------- duplicates


def components(n: int, pairs: list[Pair], model: str | None, window: float, cos: float | None, ham: int | None) -> list[int]:
    """prd 3.4.2-3.4.3, as spikes/ml/src/dups.ts `components`."""
    parent = list(range(n))

    def find(x: int) -> int:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    for p in pairs:
        if p.dt > window:
            continue
        c = p.cos.get(model) if model else None
        by_cos = cos is not None and c is not None and c >= cos
        by_ham = ham is not None and p.ham <= ham
        if by_cos or by_ham:
            ra, rb = find(p.a), find(p.b)
            if ra != rb:
                parent[ra] = rb
    return [find(i) for i in range(n)]


@dataclass
class DupScore:
    pred_pairs: int
    tp: int
    true_pairs: int
    precision: float | None
    recall: float | None
    f1: float | None
    groups: int
    pure: int
    merged: int  # predicted groups containing >= 2 labelled multi-photo clusters
    max_group: int
    hidden: int  # photos that would become near_duplicate (sum of group size - 1)
    lost_units: int  # distinct true units (clusters/uniques) hidden behind another unit's winner
    residual: int  # extra copies left: sum over true clusters of (#predicted parts - 1)


def score(data: Data, comp: list[int], keep: list[bool] | None = None) -> DupScore:
    """Pair P/R over reviewed items (dups.ts `scoreDups`) + group-level metrics."""
    keep = keep or [True] * len(comp)
    use = [data.reviewed[i] and keep[i] for i in range(len(comp))]
    by_root: dict[int, list[int]] = defaultdict(list)
    for i, r in enumerate(comp):
        if keep[i]:
            by_root[r].append(i)
    groups = [g for g in by_root.values() if len(g) > 1]
    pred_pairs = tp = pure = merged = hidden = lost = 0
    size = Counter(data.truth[i] for i in range(len(comp)) if use[i])
    for g in groups:
        rev = [i for i in g if use[i]]
        cnt = Counter(data.truth[i] for i in rev)
        pred_pairs += pairs_of(len(rev))
        tp += sum(pairs_of(c) for c in cnt.values())
        if len(cnt) == 1:
            pure += 1
        if sum(1 for t in cnt if size[t] > 1) >= 2:
            merged += 1
        hidden += len(g) - 1
        lost += len(cnt) - 1
    true_pairs = sum(pairs_of(c) for c in size.values())
    parts: dict[str, set[int]] = defaultdict(set)
    for i in range(len(comp)):
        if use[i]:
            parts[data.truth[i]].add(comp[i])
    residual = sum(len(s) - 1 for t, s in parts.items() if size[t] > 1)
    prec = tp / pred_pairs if pred_pairs else None
    rec = tp / true_pairs if true_pairs else None
    f1 = 2 * prec * rec / (prec + rec) if prec and rec else None
    return DupScore(pred_pairs, tp, true_pairs, prec, rec, f1, len(groups), pure, merged,
                    max((len(g) for g in groups), default=0), hidden, lost, residual)


def sweep(data: Data, model: str | None, keep: list[bool] | None = None) -> list[tuple[tuple, DupScore]]:
    out = []
    cos_opts: list[float | None] = ([None] + COSINES) if model else [None]
    for w in WINDOWS:
        for c in cos_opts:
            for h in [None] + HAMMINGS:
                if c is None and h is None:
                    continue
                comp = components(len(data.ids), data.pairs, model, w, c, h)
                out.append(((w, c, h), score(data, comp, keep)))
    return out


def setting_str(s: tuple) -> str:
    w, c, h = s
    parts = [f"{w:.0f} s"]
    parts.append(f"cos ≥ {c:.2f}" if c is not None else "cos off")
    parts.append(f"dHash ≤ {h}" if h is not None else "dHash off")
    return ", ".join(parts)


def score_row(label: str, s: DupScore) -> str:
    return (f"| {label} | {fmt(s.precision)} | {fmt(s.recall)} | {fmt(s.f1)} | {s.groups} | "
            f"{pct(s.pure / s.groups if s.groups else None)} | {s.merged} | {s.max_group} | "
            f"{s.hidden} | {s.lost_units} | {s.residual} |")


SCORE_HDR = ("| Setting | P | R | F1 | Groups | Pure | Merged ≥2 clusters | Max group | Hidden photos | "
             "Lost distinct units | Residual copies |\n|---|---|---|---|---|---|---|---|---|---|---|")


def best_of(results: list[tuple[tuple, DupScore]], pred) -> tuple[tuple, DupScore] | None:
    cand = [r for r in results if pred(r)]
    return max(cand, key=lambda r: (r[1].f1 or 0, r[1].precision or 0)) if cand else None


def best_recall_at_p(results: list[tuple[tuple, DupScore]], pred=lambda r: True):
    cand = [r for r in results if pred(r) and r[1].precision is not None and r[1].precision >= P_TARGET]
    return max(cand, key=lambda r: (r[1].recall or 0, r[1].precision or 0)) if cand else None


def average_precision(data: Data, model: str, window: float) -> tuple[float | None, int]:
    """Pairwise AP: candidate pairs within window ranked by cosine (no transitive closure)."""
    ps = sorted((p for p in data.pairs if p.dt <= window and model in p.cos and data.reviewed[p.a] and data.reviewed[p.b]),
                key=lambda p: -p.cos[model])
    npos = sum(1 for p in ps if is_pos(data, p))
    if not npos:
        return None, 0
    hits, ap = 0, 0.0
    for k, p in enumerate(ps, 1):
        if is_pos(data, p):
            hits += 1
            ap += hits / k
    return ap / npos, npos


# ----------------------------------------------------------------------------- time reconstruction


def relative_times(data: Data) -> tuple[list[int], list[float]]:
    """Segments = components of the candidate graph (gaps > window split them); relative time inside."""
    adj: dict[int, list[tuple[int, float]]] = defaultdict(list)
    for p in data.pairs:
        adj[p.a].append((p.b, p.dt))
        adj[p.b].append((p.a, -p.dt))
    seg = [-1] * len(data.ids)
    t = [0.0] * len(data.ids)
    s = 0
    for start in range(len(data.ids)):
        if seg[start] != -1:
            continue
        seg[start] = s
        stack = [start]
        while stack:
            x = stack.pop()
            for y, dt in adj[x]:
                if seg[y] == -1:
                    seg[y], t[y] = s, t[x] + dt
                    stack.append(y)
        s += 1
    return seg, t


# ----------------------------------------------------------------------------- junk


def classify(it: dict, zs: dict | None, p95: float, zs_t: float, dark: float, blurry: float) -> str | None:
    """prd 3.3, order as spikes/ml/src/junk.ts `classify`."""
    if (it["isPng"] and not it["hasMake"]) or (zs and zs["screenshot"] >= zs_t):
        return "screenshot"
    if zs and zs["document"] >= zs_t:
        return "document"
    low = it["exposure"] < JUNK["accidental_exposure"] and it["colorfulness"] < JUNK["accidental_colorfulness"]
    if (zs and zs["accidental"] >= zs_t) or low:
        return "accidental"
    if it["exposure"] < dark:
        return "dark"
    norm = min(1.0, it["sharpness"] / max(1e-9, p95))
    big_face = ((it.get("faces") or {}).get("maxBoxArea") or 0) >= JUNK["face_area_min"]
    if norm < blurry and not big_face:
        return "blurry"
    return None


def score_junk(pred: list[str | None], truth: list[str | None], sampled: list[bool]) -> dict[str, dict]:
    """Same estimator as spikes/ml/src/junk.ts `scoreJunk`."""
    out = {}
    for label in JUNK_LABELS + ["any"]:
        def is_true(t: str) -> bool:
            return t != "ok" if label == "any" else t == label

        n_pred = lab_pred = tp = fn_other = fn_census = rest = n_s = fn_s = 0
        for pr, t, smp in zip(pred, truth, sampled):
            flagged = pr is not None if label == "any" else pr == label
            if flagged:
                n_pred += 1
                if t is not None:
                    lab_pred += 1
                    tp += is_true(t)
            elif pr is not None:
                fn_other += t is not None and is_true(t)
            elif t is not None and not smp:
                fn_census += is_true(t)
            else:
                rest += 1
                if t is not None:
                    n_s += 1
                    fn_s += is_true(t)
        prec = tp / lab_pred if lab_pred else None
        tp_est = 0.0 if n_pred == 0 else (None if prec is None else prec * n_pred)
        fn_rest = 0.0 if rest == 0 else (None if n_s == 0 else fn_s * rest / n_s)
        fn_est = None if fn_rest is None else fn_other + fn_census + fn_rest
        rec = None if tp_est is None or fn_est is None or tp_est + fn_est == 0 else tp_est / (tp_est + fn_est)
        out[label] = dict(pred=n_pred, lab=lab_pred, tp=tp, prec=prec, fn=fn_est, sampled=n_s, rec=rec)
    return out


def junk_cell(s: dict) -> str:
    ci = wilson(s["tp"], s["lab"])
    ci_s = f" [{fmt(ci[0])}–{fmt(ci[1])}]" if ci else ""
    return f"{s['pred']} flagged; P {fmt(s['prec'])} ({s['tp']}/{s['lab']}){ci_s}; R≈{fmt(s['rec'])}"


# ----------------------------------------------------------------------------- report sections


def model_health(data: Data, out: list[str]) -> dict[str, bool]:
    out.append("## 1. Input validity (run this first)\n")
    out.append("A working CLIP-class model gives pair cosines spread over roughly 0.5–1.0 on a trip and clearly "
               "different zero-shot scores per photo. AUC = P(labelled-duplicate pair scores higher than a non-duplicate "
               "candidate pair); 0.5 = no signal.\n")
    out.append(f"*Burst cos* = median cosine over physical bursts (pairs ≤ {BURST_DT_SEC:.0f} s apart with dHash ≤ {BURST_HAM}, "
               f"i.e. the same framing); it must be ≥ {MIN_BURST_COS}. Degenerate if burst cos < {MIN_BURST_COS}, "
               f"or pair-cos spread < {MIN_COS_SPREAD}, or zero-shot top-label std < {MIN_ZS_STD}.\n")
    if not data.emb_runs:
        out.append("**This export does not record the embedding execution provider** (spike ANALYSIS_VERSION < 3). "
                   "ORT Web's WebGPU EP gives wrong embeddings (int8 degenerate, fp16 drift); re-run Analyze with the current spike (WASM).\n")
    out.append("| Signal | EP | Pair value quantiles min/5/25/50/75/95/max (all candidate pairs) | Spread p95−p5 | "
               "Burst cos (n) | Zero-shot top-label std | Distinct zero-shot vectors | AUC vs labels | Verdict |")
    out.append("|---|---|---|---|---|---|---|---|---|")
    bursts = [p for p in data.pairs if p.dt <= BURST_DT_SEC and p.ham <= BURST_HAM]
    healthy: dict[str, bool] = {}
    pos = [p for p in data.pairs if is_pos(data, p) and data.reviewed[p.a] and data.reviewed[p.b]]
    neg = [p for p in data.pairs if not is_pos(data, p) and data.reviewed[p.a] and data.reviewed[p.b]]
    for m in data.models:
        vals = [p.cos[m] for p in data.pairs if m in p.cos]
        q = quantiles(vals)
        spread = percentile(vals, 0.95) - percentile(vals, 0.05)
        tops, distinct = [], set()
        for it in data.items:
            zs = it["zeroShot"].get(m, {}).get("centroid")
            if zs:
                tops.append(max(zs.values()))
                distinct.add(tuple(round(v, 4) for v in zs.values()))
        zstd = statistics.pstdev(tops) if len(tops) > 1 else 0.0
        a = auc([p.cos[m] for p in pos if m in p.cos], [p.cos[m] for p in neg if m in p.cos])
        bc = [p.cos[m] for p in bursts if m in p.cos]
        bmed = statistics.median(bc) if bc else None
        ok = spread >= MIN_COS_SPREAD and zstd >= MIN_ZS_STD and (bmed is None or bmed >= MIN_BURST_COS)
        run = data.emb_runs.get(m, {})
        ep = run.get("ep", "unknown")
        # ORT Web 1.31.1 WebGPU EP numerics are wrong: int8 degenerate, fp16 drifts (docs/spikes/ml.md "Root cause").
        if ep == "webgpu":
            ok = False
        healthy[m] = ok
        verdict = "ok" if ok else ("**WebGPU EP: not trusted (see docs/spikes/ml.md)**" if ep == "webgpu" and spread >= MIN_COS_SPREAD
                                   else "**DEGENERATE — embeddings unusable**")
        out.append(f"| cos `{m}` | {ep}{' (int8: WebGPU blocked)' if run.get('blockedWebGpu') else ''} | {' / '.join(fmt(v, 4) for v in q)} | {fmt(spread, 4)} | {fmt(bmed, 3)} ({len(bc)}) | {fmt(zstd, 4)} | "
                   f"{len(distinct)} of {len(tops)} | {fmt(a)} | {verdict} |")
    ha = auc([-p.ham for p in pos], [-p.ham for p in neg])
    out.append(f"| dHash Hamming | — | {' / '.join(str(int(v)) for v in quantiles([p.ham for p in data.pairs]))} | — | — | — | — | "
               f"{fmt(ha)} | computed without ML (see §2 for a burst sanity check) |")
    ta = auc([-p.dt for p in pos], [-p.dt for p in neg])
    out.append(f"| time gap (smaller = more similar) | — | {' / '.join(f'{v:.0f}' for v in quantiles([p.dt for p in data.pairs]))} s "
               f"| — | — | — | — | {fmt(ta)} | baseline |")
    out.append("")
    aes = [v for it in data.items for v in it.get("aesthetic", {}).values()]
    if aes:
        out.append(f"Aesthetic head score (LAION V1 on OpenAI embeddings) quantiles: {qrow(aes, 2)} "
                   "(a working head spreads over several points of the 1–10 scale).\n")
    return healthy


def dhash_sanity(data: Data, out: list[str]) -> None:
    out.append("### dHash sanity by time gap\n")
    out.append("Photos taken ≤ 2 s apart are almost always the same framing, so their dHash distance must be small if dHash works.\n")
    out.append("| Gap | Candidate pairs | of them labelled duplicates | Hamming quantiles min/5/25/50/75/95/max |")
    out.append("|---|---|---|---|")
    for lo, hi in ((0, 2), (3, 10), (11, 30), (31, 120), (121, 300)):
        ps = [p for p in data.pairs if lo <= p.dt <= hi]
        npos = sum(1 for p in ps if is_pos(data, p))
        out.append(f"| {lo}–{hi} s | {len(ps)} | {npos} | {' / '.join(str(int(v)) for v in quantiles([p.ham for p in ps]))} |")
    out.append("")


def label_sanity(data: Data, out: list[str], healthy: dict[str, bool]) -> list[bool]:
    """Returns `burst_like` per item: True unless the item is in a scene-like cluster."""
    seg, t = relative_times(data)
    members: dict[str, list[int]] = defaultdict(list)
    for i, c in enumerate(data.labelled_cluster):
        if c is not None:
            members[c].append(i)
    out.append("## 2. Label sanity: burst or scene?\n")
    sizes = Counter(len(v) for v in members.values())
    in_clusters = sum(len(v) for v in members.values() if len(v) > 1)
    out.append(f"Labelled clusters: {len(members)} ({sum(1 for v in members.values() if len(v) > 1)} with ≥ 2 photos); "
               f"photos in multi-photo clusters: {in_clusters} of {len(data.ids)} ({pct(in_clusters / len(data.ids))}); "
               f"reviewed: {sum(data.reviewed)}. Size histogram: "
               + ", ".join(f"{k}:{v}" for k, v in sorted(sizes.items())) + ".\n")
    total_true = sum(pairs_of(len(v)) for v in members.values())
    reach = sum(1 for p in data.pairs if is_pos(data, p))
    out.append(f"Labelled duplicate pairs: {total_true}; of them within the exported 300 s candidate window: {reach} "
               f"({pct(reach / total_true if total_true else None)}). Pairs further apart are never compared directly (prd 3.4.1); "
               "they can only be found through transitive chains of closer pairs (prd 3.4.3).\n")

    def describe(ids: list[int]) -> dict:
        segs = {seg[i] for i in ids}
        span = None
        if len(segs) == 1:
            ts = [t[i] for i in ids]
            span = max(ts) - min(ts)
        s = set(ids)
        ps = [p for p in data.pairs if p.a in s and p.b in s]
        return dict(n=len(ids), segs=len(segs), span=span, pairs=len(ps), total=pairs_of(len(ids)),
                    ham=[p.ham for p in ps], cos={m: [p.cos[m] for p in ps if m in p.cos] for m in data.models})

    def span_str(d: dict) -> str:
        return f"{d['span']:.0f} s" if d["span"] is not None else f"> 300 s ({d['segs']} time segments split by gaps > 300 s)"

    out.append("### Largest clusters\n")
    out.append("| Size | Time span | Pairs within 300 s / all | Hamming min/median/max | "
               + " | ".join(f"cos min/median `{m}`" for m in data.models) + " |")
    out.append("|---|---|---|---|" + "---|" * len(data.models))
    big = sorted(members.values(), key=len, reverse=True)
    for ids in big[:6]:
        d = describe(ids)
        hs = sorted(d["ham"])
        hcell = f"{hs[0]} / {statistics.median(hs):.0f} / {hs[-1]}" if hs else "—"
        cells = []
        for m in data.models:
            cs = d["cos"][m]
            cells.append(f"{fmt(min(cs), 3)} / {fmt(statistics.median(cs), 3)}" if cs else "—")
        out.append(f"| {d['n']} | {span_str(d)} | {d['pairs']} / {d['total']} | {hcell} | " + " | ".join(cells) + " |")
    out.append("")

    # all multi-photo clusters: span distribution and burst/scene classification
    spans_known, multi_seg, burst_ids, scene_clusters = [], 0, set(), 0
    burst_like = [True] * len(data.ids)
    for ids in big:
        if len(ids) < 2:
            continue
        d = describe(ids)
        if d["span"] is not None:
            spans_known.append(d["span"])
        else:
            multi_seg += 1
        # "burst-like" by time only (a dHash criterion would bias the dHash evaluation on this subset)
        if d["span"] is not None and d["span"] <= SCENE_SPAN_SEC:
            burst_ids.update(ids)
        else:
            scene_clusters += 1
            for i in ids:
                burst_like[i] = False
    n_multi = sum(1 for v in members.values() if len(v) > 1)
    out.append(f"All {n_multi} multi-photo clusters: span quantiles min/5/25/50/75/95/max (clusters inside one segment, "
               f"n = {len(spans_known)}): {qrow(spans_known, 0)} s; clusters crossing a > 300 s gap: {multi_seg}.\n")
    out.append(f"Burst-like clusters (time span ≤ {SCENE_SPAN_SEC:.0f} s): {n_multi - scene_clusters} "
               f"({len(burst_ids)} photos); scene-like (longer): {scene_clusters} "
               f"({sum(1 for b in burst_like if not b)} photos).\n")
    tail = [p for p in data.pairs if is_pos(data, p)]
    out.append(f"Labelled-duplicate candidate pairs by gap: ≤ 2 s {sum(p.dt <= 2 for p in tail)}, 3–30 s "
               f"{sum(2 < p.dt <= 30 for p in tail)}, 31–120 s {sum(30 < p.dt <= 120 for p in tail)}, "
               f"121–300 s {sum(p.dt > 120 for p in tail)}.\n")
    dhash_sanity(data, out)
    return burst_like


def dup_section(data: Data, out: list[str], healthy: dict[str, bool], burst_like: list[bool]) -> dict:
    out.append("## 3. Near-duplicates (prd 3.4)\n")
    out.append("Rule as `spikes/ml/src/dups.ts`: pair within window AND (cos ≥ T_cos OR dHash ≤ T_ham); 'off' drops that term; "
               "groups = connected components. Pair P/R over reviewed photos. Group columns: *Pure* = all members in one "
               "labelled unit; *Merged* = groups containing ≥ 2 labelled multi-photo clusters; *Hidden* = photos that "
               "become `near_duplicate`; *Lost distinct units* = labelled clusters/unique photos hidden behind another "
               "unit's winner (the costly error); *Residual copies* = labelled duplicates left un-grouped. Window 300 s = "
               "the export's candidate window (\"∞\").\n")
    summary: dict = {}
    for scope, keep in (("all labels", None), ("burst-like clusters only (photos of scene-like clusters removed)", burst_like)):
        out.append(f"### Scope: {scope}\n")
        if keep is not None:
            out.append(f"Photos kept: {sum(keep)} of {len(keep)}.\n")
        out.append(SCORE_HDR)
        prd = PRD_DUP
        tg = [(g, score(data, components(len(data.ids), data.pairs, None, g, None, 64), keep)) for g in TIME_GAPS]
        for g, s in tg:
            out.append(score_row(f"time only: all pairs ≤ {g:.0f} s", s))
        dh = sweep(data, None, keep)
        b = best_of(dh, lambda r: True)
        if b:
            out.append(score_row(f"dHash only, best F1: {setting_str(b[0])}", b[1]))
        prd_dh = score(data, components(len(data.ids), data.pairs, None, prd[0], None, prd[2]), keep)
        out.append(score_row(f"dHash only, prd {prd[0]:.0f} s / ≤ {prd[2]} (degraded mode 3.2.6)", prd_dh))
        br = best_recall_at_p(dh)
        out.append(score_row(f"dHash only, best R at P ≥ {P_TARGET}: {setting_str(br[0])}", br[1]) if br
                   else f"| dHash only, best R at P ≥ {P_TARGET} | none reaches P ≥ {P_TARGET} | | | | | | | | | |")
        for m in data.models:
            tag = "" if healthy[m] else " ⚠ degenerate"
            res = sweep(data, m, keep)
            prd_s = score(data, components(len(data.ids), data.pairs, m, *prd), keep)
            out.append(score_row(f"`{m}`{tag} prd: {setting_str(prd)}", prd_s))
            b = best_of(res, lambda r: True)
            if b:
                out.append(score_row(f"`{m}`{tag} best F1: {setting_str(b[0])}", b[1]))
            bc = best_of(res, lambda r: r[0][2] is None)
            if bc:
                out.append(score_row(f"`{m}`{tag} cos only, best F1: {setting_str(bc[0])}", bc[1]))
            br = best_recall_at_p(res)
            out.append(score_row(f"`{m}`{tag} best R at P ≥ {P_TARGET}: {setting_str(br[0])}", br[1]) if br
                       else f"| `{m}`{tag} best R at P ≥ {P_TARGET} | none reaches P ≥ {P_TARGET} | | | | | | | | | |")
            if keep is None:
                summary[m] = dict(prd=prd_s, best=b, best_r=br)
        out.append("")
    out.append("### Pairwise average precision (candidate pairs ranked by cosine, no transitive closure)\n")
    out.append("| Model | AP ≤ 120 s | AP ≤ 300 s | Positives ≤ 300 s | Base rate ≤ 300 s |\n|---|---|---|---|---|")
    for m in data.models:
        a1, _ = average_precision(data, m, 120)
        a3, npos = average_precision(data, m, 300)
        n_all = sum(1 for p in data.pairs if data.reviewed[p.a] and data.reviewed[p.b])
        out.append(f"| `{m}`{'' if healthy[m] else ' ⚠ degenerate'} | {fmt(a1)} | {fmt(a3)} | {npos} | {fmt(npos / n_all if n_all else None)} |")
    out.append("\nAP equal to the base rate means the ranking carries no information.\n")
    return summary


def junk_section(data: Data, out: list[str], healthy: dict[str, bool]) -> None:
    out.append("## 4. Junk (prd 3.3)\n")
    truth = [it.get("junkLabel") for it in data.items]
    sampled = [bool(it.get("junkSampled")) for it in data.items]
    c = Counter(t for t in truth)
    for lab in THRESHOLD_LABELS:
        if c.get(lab, 0) < MIN_THRESHOLD_LABELS:
            out.append(f"> Too few labelled `{lab}` photos (n = {c.get(lab, 0)}) to move that threshold.\n")
    out.append("Labels: " + ", ".join(f"{k if k else 'unlabelled'} {v}" for k, v in sorted(c.items(), key=lambda kv: str(kv[0])))
               + f"; `sampled` (random not-flagged sample): {sum(sampled)}. Recall uses the stratified estimator of "
               "`spikes/ml/src/junk.ts` `scoreJunk`; precision brackets are Wilson 95% intervals.\n")
    p95 = percentile([it["sharpness"] for it in data.items], 0.95)
    norms = [min(1.0, it["sharpness"] / max(1e-9, p95)) for it in data.items]
    for lab in ("blurry", "screenshot", "ok"):
        sel = [n for n, t in zip(norms, truth) if t == lab]
        if sel:
            out.append(f"- sharpnessNorm of photos labelled `{lab}` (n = {len(sel)}): {qrow(sel, 3)}")
    png = sum(1 for it, t in zip(data.items, truth) if t == "screenshot" and it["isPng"] and not it["hasMake"])
    out.append(f"- labelled screenshots caught by the deterministic part (PNG without Make): {png} of {c.get('screenshot', 0)}")
    exp = [it["exposure"] for it in data.items]
    out.append(f"- exposure quantiles (all photos): {qrow(exp, 3)}; photos with exposure < 0.20: {sum(e < 0.2 for e in exp)}")
    out.append("")
    configs: list[tuple[str, str | None, str]] = [("no zero-shot (degraded mode, prd 3.2.6)", None, "centroid")]
    for m in data.models:
        configs.append((f"`{m}` centroid{'' if healthy[m] else ' ⚠ degenerate'}", m, "centroid"))
    for name, m, mode in configs:
        out.append(f"### {name}\n")
        out.append("| zs / dark / blurry | " + " | ".join(JUNK_LABELS + ["any"]) + " |")
        out.append("|---|" + "---|" * (len(JUNK_LABELS) + 1))
        zs_list = ZS_SWEEP if m else [JUNK["zs"]]
        rows = []
        for zt in zs_list:
            rows.append((zt, JUNK["dark"], JUNK["blurry"]))
        for dk in DARK_SWEEP:
            if dk != JUNK["dark"]:
                rows.append((JUNK["zs"], dk, JUNK["blurry"]))
        for bl in BLURRY_SWEEP:
            if bl != JUNK["blurry"]:
                rows.append((JUNK["zs"], JUNK["dark"], bl))
        for zt, dk, bl in rows:
            pred = []
            for it in data.items:
                zs = it["zeroShot"].get(m, {}).get(mode) if m else None
                pred.append(classify(it, zs, p95, zt, dk, bl))
            sc = score_junk(pred, truth, sampled)
            mark = " (prd)" if (zt, dk, bl) == (JUNK["zs"], JUNK["dark"], JUNK["blurry"]) else ""
            label = f"{zt if m else '—'} / {dk} / {bl}{mark}"
            out.append(f"| {label} | " + " | ".join(junk_cell(sc[k]) for k in JUNK_LABELS + ["any"]) + " |")
        out.append("")


def ranking_section(data: Data, out: list[str], healthy: dict[str, bool], summary: dict) -> None:
    out.append("## 5. Model ranking\n")
    out.append("| Model | Valid embeddings | prd setting F1 | Best F1 | AP ≤ 300 s | Licence |\n|---|---|---|---|---|---|")
    for m in data.models:
        s = summary.get(m, {})
        a3, _ = average_precision(data, m, 300)
        best = s.get("best")
        out.append(f"| `{m}` | {'yes' if healthy[m] else '**no**'} | {fmt(s['prd'].f1) if s else '—'} | "
                   f"{fmt(best[1].f1) if best else '—'} | {fmt(a3)} | {LICENCES.get(m.split(':')[0], '?')} |")
    out.append("\nApple MobileCLIP: rejected (Apple ML Research Model License, research only).\n")
    if not any(healthy.values()):
        out.append("**No model can be ranked from this export: every embedding set is degenerate.**\n")


def main() -> None:
    if len(sys.argv) != 3:
        raise SystemExit("usage: calibrate.py <t3-calibration.json> <report.md>")
    data = load(sys.argv[1])
    out = ["# T3 calibration report (aggregates only)\n",
           f"Input schema trip-pack/t3-calibration@1; photos {len(data.ids)}; candidate pairs {len(data.pairs)}; "
           f"models {', '.join('`' + m + '`' for m in data.models)}.\n"]
    healthy = model_health(data, out)
    burst_like = label_sanity(data, out, healthy)
    summary = dup_section(data, out, healthy, burst_like)
    junk_section(data, out, healthy)
    ranking_section(data, out, healthy, summary)
    text = "\n".join(out) + "\n"
    with open(sys.argv[2], "w", encoding="utf-8", newline="\n") as f:
        f.write(text)
    # The report goes only to the file: echoing it to stdout duplicated it when stdout was redirected
    # into the same file.
    print(f"wrote {sys.argv[2]} ({len(out)} blocks, {len(text)} chars)")


if __name__ == "__main__":
    main()
