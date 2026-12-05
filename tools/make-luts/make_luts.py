"""Generate the trip colour-look LUTs: warm, cinematic, film (prd 3.8.7).

Output: packages/assets/luts/<id>.cube — Adobe/Resolve 3D LUT format, LUT_3D_SIZE 33, red index
changes fastest, DOMAIN_MIN/MAX 0..1, 6 decimals. Own work (CC0), built only from the documented
grading parameters below; no third-party LUT is sampled or derived.

All grades work on gamma-encoded (display-referred, BT.709/sRGB) RGB in [0, 1], the same space the
renderer samples the LUT in after colour normalization (prd 3.8.6). Stage order per grade:

  1. saturation around Rec.709 luma (identity on the neutral axis);
  2. split toning: additive per-channel tints weighted by luma (shadows / highlights), optionally
     attenuated on skin hues;
  3. per-channel tone curve (monotonic);
  4. ASC-CDL style per-channel slope / offset / power (monotonic);
  5. clamp to [0, 1].

Invariants (asserted here and by packages/assets/test/luts.test.ts): every value is in [0, 1];
on the neutral axis each channel is non-decreasing; neutral mid-grey shifts by < 0.1 per channel.

Deterministic: stdlib only, no randomness, fixed formatting, LF line endings.

Usage (repo root):
  python -I tools/make-luts/make_luts.py           # (re)write the .cube files
  python -I tools/make-luts/make_luts.py --check   # exit 1 if the files differ from a fresh build
"""

from __future__ import annotations

import argparse
import colorsys
import sys
from dataclasses import dataclass
from pathlib import Path

LUT_SIZE = 33  # prd 3.8.7
REPO_ROOT = Path(__file__).resolve().parents[2]
OUT_DIR = REPO_ROOT / "packages" / "assets" / "luts"

LUMA = (0.2126, 0.7152, 0.0722)  # Rec.709 luma weights
MID_GREY_MAX_SHIFT = 0.1

RGB = tuple[float, float, float]


@dataclass(frozen=True)
class Grade:
    """Documented grading parameters of one look (see packages/assets/luts/README.md)."""

    lut_id: str
    title: str
    saturation: float
    shadow_tint: RGB  # added at full shadow weight (luma 0)
    highlight_tint: RGB  # added at full highlight weight (luma 1)
    shadow_end: float  # shadow weight fades 1 -> 0 over luma [0, shadow_end]
    highlight_start: float  # highlight weight fades 0 -> 1 over luma [highlight_start, 1]
    skin_protect: float  # 0..1: how much split toning is removed on skin hues
    s_curve: float  # 0..1: blend toward smoothstep (contrast around 0.5)
    black_lift: float  # output black level (fade)
    white_level: float  # output white level (highlight roll-off ceiling)
    shoulder: float  # 0..1: strength of the highlight roll-off (concave shoulder)
    slope: RGB
    offset: RGB
    power: RGB


GRADES: tuple[Grade, ...] = (
    # warm: white balance toward amber (red up, blue down), slight shadow lift, mild saturation.
    Grade(
        lut_id="warm",
        title="Trip Pack warm",
        saturation=1.08,
        shadow_tint=(0.0, 0.0, 0.0),
        highlight_tint=(0.0, 0.0, 0.0),
        shadow_end=0.5,
        highlight_start=0.5,
        skin_protect=0.0,
        s_curve=0.0,
        black_lift=0.02,
        white_level=1.0,
        shoulder=0.25,
        slope=(1.04, 1.0, 0.92),
        offset=(0.01, 0.005, 0.0),
        power=(0.97, 1.0, 1.04),
    ),
    # cinematic: teal shadows / orange highlights, skin hues protected, gentle S-curve.
    Grade(
        lut_id="cinematic",
        title="Trip Pack cinematic",
        saturation=0.95,
        shadow_tint=(-0.035, 0.008, 0.03),
        highlight_tint=(0.035, 0.008, -0.04),
        shadow_end=0.55,
        highlight_start=0.45,
        skin_protect=0.7,
        s_curve=0.3,
        black_lift=0.0,
        white_level=1.0,
        shoulder=0.0,
        slope=(1.0, 1.0, 1.0),
        offset=(0.0, 0.0, 0.0),
        power=(1.0, 1.0, 1.0),
    ),
    # film: faded (lifted) blacks, soft highlight roll-off, green-ish shadows, warm highlights,
    # reduced saturation.
    Grade(
        lut_id="film",
        title="Trip Pack film",
        saturation=0.82,
        shadow_tint=(-0.008, 0.016, -0.002),
        highlight_tint=(0.022, 0.008, -0.022),
        shadow_end=0.5,
        highlight_start=0.5,
        skin_protect=0.0,
        s_curve=0.12,
        black_lift=0.06,
        white_level=0.96,
        shoulder=0.5,
        slope=(1.0, 1.0, 1.0),
        offset=(0.0, 0.0, 0.0),
        power=(1.0, 1.0, 1.0),
    ),
)


def clamp01(x: float) -> float:
    return 0.0 if x <= 0.0 else 1.0 if x >= 1.0 else x


def smoothstep(e0: float, e1: float, x: float) -> float:
    t = clamp01((x - e0) / (e1 - e0))
    return t * t * (3.0 - 2.0 * t)


def luma(c: RGB) -> float:
    return LUMA[0] * c[0] + LUMA[1] * c[1] + LUMA[2] * c[2]


def saturate(c: RGB, amount: float) -> RGB:
    y = luma(c)
    return (y + amount * (c[0] - y), y + amount * (c[1] - y), y + amount * (c[2] - y))


def skin_weight(c: RGB) -> float:
    """1 on typical skin hues (orange, ~25 deg) with some saturation, 0 elsewhere."""
    h, s, v = colorsys.rgb_to_hsv(clamp01(c[0]), clamp01(c[1]), clamp01(c[2]))
    hue_deg = h * 360.0
    dist = min(abs(hue_deg - 25.0), 360.0 - abs(hue_deg - 25.0))
    hue_w = 1.0 - smoothstep(10.0, 30.0, dist)
    sat_w = smoothstep(0.08, 0.2, s) * (1.0 - smoothstep(0.75, 0.95, s))
    val_w = smoothstep(0.1, 0.3, v)
    return hue_w * sat_w * val_w


def split_tone(c: RGB, g: Grade) -> RGB:
    y = clamp01(luma(c))
    ws = 1.0 - smoothstep(0.0, g.shadow_end, y)
    wh = smoothstep(g.highlight_start, 1.0, y)
    k = 1.0 - g.skin_protect * skin_weight(c)
    return tuple(
        c[i] + k * (ws * g.shadow_tint[i] + wh * g.highlight_tint[i]) for i in range(3)
    )  # type: ignore[return-value]


def tone(x: float, g: Grade) -> float:
    """Per-channel monotonic curve: S-curve, then shoulder, then fade (black lift / white level)."""
    x = clamp01(x)
    x = x + g.s_curve * (x * x * (3.0 - 2.0 * x) - x)  # derivative >= 1 - s_curve > 0
    # x + s*x^2*(1-x) >= x: upper-midtone lift easing into white (shoulder); monotonic for s < 1
    x = x + g.shoulder * ((1.0 - (1.0 - x) ** 2) - x) * x
    return g.black_lift + (g.white_level - g.black_lift) * clamp01(x)


def cdl(x: float, i: int, g: Grade) -> float:
    v = max(0.0, x * g.slope[i] + g.offset[i])
    return v ** g.power[i]


def apply_grade(c: RGB, g: Grade) -> RGB:
    c = saturate(c, g.saturation)
    c = split_tone(c, g)
    return tuple(clamp01(cdl(tone(c[i], g), i, g)) for i in range(3))  # type: ignore[return-value]


def build_lut(g: Grade) -> list[RGB]:
    n = LUT_SIZE
    rows: list[RGB] = []
    for bi in range(n):  # red fastest, then green, then blue
        for gi in range(n):
            for ri in range(n):
                rows.append(apply_grade((ri / (n - 1), gi / (n - 1), bi / (n - 1)), g))
    return rows


def check_invariants(g: Grade, rows: list[RGB]) -> None:
    n = LUT_SIZE
    if len(rows) != n**3:
        raise SystemExit(f"{g.lut_id}: expected {n**3} rows, got {len(rows)}")
    if not all(0.0 <= v <= 1.0 for row in rows for v in row):
        raise SystemExit(f"{g.lut_id}: value outside [0, 1]")
    grey = [rows[i + i * n + i * n * n] for i in range(n)]
    for ch in range(3):
        values = [round(row[ch], 6) for row in grey]
        if not all(b >= a for a, b in zip(values, values[1:])):
            raise SystemExit(f"{g.lut_id}: grey axis not monotonic in channel {ch}")
    mid = grey[(n - 1) // 2]
    if not all(abs(v - 0.5) < MID_GREY_MAX_SHIFT for v in mid):
        raise SystemExit(f"{g.lut_id}: mid grey shifted too far: {mid}")


def describe(g: Grade) -> list[str]:
    return [
        f"# saturation {g.saturation}; shadow tint {g.shadow_tint} to luma {g.shadow_end};",
        f"# highlight tint {g.highlight_tint} from luma {g.highlight_start};",
        f"# skin protect {g.skin_protect}; s-curve {g.s_curve}; black lift {g.black_lift};",
        f"# white level {g.white_level}; shoulder {g.shoulder};",
        f"# CDL slope {g.slope} offset {g.offset} power {g.power}",
    ]


def render_cube(g: Grade, rows: list[RGB]) -> str:
    lines = [
        f'TITLE "{g.title}"',
        "# Generated by tools/make-luts/make_luts.py - own work, CC0-1.0 (no third-party source).",
        *describe(g),
        f"LUT_3D_SIZE {LUT_SIZE}",
        "DOMAIN_MIN 0.0 0.0 0.0",
        "DOMAIN_MAX 1.0 1.0 1.0",
        *(f"{r:.6f} {gr:.6f} {b:.6f}" for r, gr, b in rows),
    ]
    return "\n".join(lines) + "\n"


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n", 1)[0])
    parser.add_argument("--check", action="store_true", help="verify files are up to date")
    args = parser.parse_args()

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    stale: list[str] = []
    for g in GRADES:
        rows = build_lut(g)
        check_invariants(g, rows)
        text = render_cube(g, rows)
        path = OUT_DIR / f"{g.lut_id}.cube"
        if args.check:
            current = path.read_bytes().decode("utf-8") if path.exists() else ""
            if current != text:
                stale.append(path.name)
        else:
            path.write_bytes(text.encode("utf-8"))
            print(f"wrote {path.relative_to(REPO_ROOT)} ({len(rows)} rows)")
    if stale:
        print(f"stale LUTs: {', '.join(stale)}; rerun without --check", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
