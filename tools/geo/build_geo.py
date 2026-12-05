"""Build the offline reverse-geocoding dataset (prd 3.10) from GeoNames.

Inputs (downloaded once into a git-ignored cache, ``tools/geo/.cache/``):
  - cities15000.zip       cities with population > 15000 (or capitals)
  - alternateNamesV2.zip  alternate names; streamed, only Russian names of the needed ids are kept
  - countryInfo.txt       ISO code -> English country name + country geonameid

Output: ``packages/assets/geo/cities.bin`` — a compact grid-indexed binary file, decoded by
``packages/core/src/chapters/geo.ts``. Stdlib only. The output is deterministic: the same inputs
always produce byte-identical output (no timestamps inside the file).

Data: GeoNames (geonames.org), CC BY 4.0.

Binary format v1 (all integers little-endian; every section starts 4-byte aligned):

  Header (32 bytes)
    0  char[4]  magic "TPGE"
    4  u16      version = 1
    6  u16      reserved = 0
    8  u32      cellMicroDeg   grid cell size in microdegrees; must divide 180e6 and 360e6
    12 u32      cityCount  N
    16 u32      countryCount C
    20 u32      stringCount S
    24 u32      stringBytesLength B
    28 u32      reserved = 0
  cellOffsets  u32[rows*cols + 1]  cities of cell k are [cellOffsets[k], cellOffsets[k+1])
                                   rows = 180e6/cell, cols = 360e6/cell,
                                   k = row*cols + col, row = floor((lat+90)/cell),
                                   col = floor((lon+180)/cell)
  cityLat      i32[N]  microdegrees
  cityLon      i32[N]  microdegrees
  cityName     u32[N]  string index
  cityCountry  u16[N]  country index, 0xFFFF = unknown; then zero padding to 4 bytes
  countryName  u32[C]  string index
  stringOffsets u32[S + 1]  byte offsets into stringBytes
  stringBytes  u8[B]   UTF-8; the file ends exactly here

Cities exclude EXCLUDED_FEATURE_CODES (city sections, historical/abandoned/destroyed places).
Cities are ordered by cell, then population desc, then geonameid asc.

Name choice (prd 2.3): the Russian alternate name when available, else the GeoNames ``name``
(the international Latin-script name). Russian candidates exclude colloquial and historic names.
Cities rank preferred > short > other; countries rank short > preferred > other (so "Россия",
not "Российская Федерация"); ties by lowest alternateNameId. Country fallback: English name
from countryInfo.txt.

Usage:
  python tools/geo/build_geo.py [--cache-dir DIR] [--out FILE] [--cell-deg 1] [--offline]
"""

from __future__ import annotations

import argparse
import gzip
import hashlib
import io
import json
import struct
import sys
import urllib.request
import zipfile
from dataclasses import dataclass
from pathlib import Path

BASE_URL = "https://download.geonames.org/export/dump/"
FILES = ("cities15000.zip", "alternateNamesV2.zip", "countryInfo.txt")
MAGIC = b"TPGE"
VERSION = 1
HEADER_SIZE = 32
NO_COUNTRY = 0xFFFF
MICRO = 1_000_000
# Feature codes that are not a place to name a chapter after: sections of a bigger city (PPLX,
# e.g. Istanbul's "Eminönü", Tokyo's "Yoyogi" — titles should say the city) and historical,
# abandoned or destroyed places.
EXCLUDED_FEATURE_CODES = frozenset({"PPLX", "PPLH", "PPLQ", "PPLW"})

REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_CACHE = Path(__file__).resolve().parent / ".cache"
DEFAULT_OUT = REPO_ROOT / "packages" / "assets" / "geo" / "cities.bin"


@dataclass(frozen=True)
class City:
    geoname_id: int
    name: str
    lat_micro: int
    lon_micro: int
    country_code: str
    population: int


@dataclass(frozen=True)
class Country:
    code: str
    name_en: str
    geoname_id: int


def download(cache: Path, offline: bool) -> dict[str, str]:
    """Download missing inputs; return {file: Last-Modified} (from a sidecar json)."""
    cache.mkdir(parents=True, exist_ok=True)
    meta_path = cache / "sources.json"
    meta: dict[str, str] = json.loads(meta_path.read_text("utf-8")) if meta_path.exists() else {}
    for name in FILES:
        target = cache / name
        if target.exists():
            continue
        if offline:
            sys.exit(f"missing {target} and --offline is set")
        print(f"downloading {name} ...", flush=True)
        tmp = target.with_suffix(target.suffix + ".part")
        req = urllib.request.Request(BASE_URL + name, headers={"User-Agent": "trip-pack-geo-builder"})
        with urllib.request.urlopen(req) as resp, open(tmp, "wb") as out:
            meta[name] = resp.headers.get("Last-Modified", "unknown")
            while chunk := resp.read(1 << 20):
                out.write(chunk)
        tmp.replace(target)
        meta_path.write_text(json.dumps(meta, indent=2, sort_keys=True), "utf-8")
    return meta


def read_countries(path: Path) -> dict[str, Country]:
    countries: dict[str, Country] = {}
    for line in path.read_text("utf-8").splitlines():
        if not line or line.startswith("#"):
            continue
        cols = line.split("\t")
        code, name_en, geoname_id = cols[0], cols[4], cols[16]
        if code and name_en and geoname_id:
            countries[code] = Country(code, name_en, int(geoname_id))
    return countries


def read_cities(path: Path) -> list[City]:
    cities: list[City] = []
    with zipfile.ZipFile(path) as zf, zf.open("cities15000.txt") as raw:
        for line in io.TextIOWrapper(raw, encoding="utf-8", newline="\n"):
            cols = line.rstrip("\n").split("\t")
            if len(cols) < 15 or cols[7] in EXCLUDED_FEATURE_CODES:
                continue
            cities.append(
                City(
                    geoname_id=int(cols[0]),
                    name=cols[1],
                    lat_micro=round(float(cols[4]) * MICRO),
                    lon_micro=round(float(cols[5]) * MICRO),
                    country_code=cols[8],
                    population=int(cols[14] or 0),
                )
            )
    return cities


def read_ru_names(path: Path, city_ids: set[int], country_ids: set[int]) -> dict[int, str]:
    """Stream alternateNamesV2 and choose one Russian name per wanted geonameid."""
    best: dict[int, tuple[tuple[int, int, int], str]] = {}
    wanted = city_ids | country_ids
    with zipfile.ZipFile(path) as zf, zf.open("alternateNamesV2.txt") as raw:
        for line in io.TextIOWrapper(raw, encoding="utf-8", newline="\n"):
            cols = line.rstrip("\n").split("\t")
            if len(cols) < 8 or cols[2] != "ru":
                continue
            gid = int(cols[1])
            if gid not in wanted:
                continue
            name = cols[3].strip()
            preferred, short = cols[4] == "1", cols[5] == "1"
            colloquial, historic = cols[6] == "1", cols[7] == "1"
            if not name or colloquial or historic:
                continue
            alt_id = int(cols[0])
            if gid in country_ids:
                rank = (0 if short else 1, 0 if preferred else 1, alt_id)
            else:
                rank = (0 if preferred else 1, 0 if short else 1, alt_id)
            current = best.get(gid)
            if current is None or rank < current[0]:
                best[gid] = (rank, name)
    return {gid: name for gid, (_, name) in best.items()}


class StringTable:
    def __init__(self) -> None:
        self.index: dict[str, int] = {}
        self.items: list[bytes] = []

    def add(self, value: str) -> int:
        idx = self.index.get(value)
        if idx is None:
            idx = len(self.items)
            self.index[value] = idx
            self.items.append(value.encode("utf-8"))
        return idx


def cell_of(lat_micro: int, lon_micro: int, cell: int, rows: int, cols: int) -> int:
    row = min((lat_micro + 90 * MICRO) // cell, rows - 1)
    col = ((lon_micro + 180 * MICRO) // cell) % cols
    return row * cols + col


def pad4(buf: bytearray) -> None:
    buf.extend(b"\0" * (-len(buf) % 4))


def build(
    cities: list[City], countries: dict[str, Country], ru: dict[int, str], cell_deg: float
) -> bytes:
    cell = round(cell_deg * MICRO)
    if (180 * MICRO) % cell or (360 * MICRO) % cell:
        sys.exit(f"cell size {cell_deg} must divide 180 and 360")
    rows, cols = 180 * MICRO // cell, 360 * MICRO // cell

    strings = StringTable()
    country_codes = sorted(countries)
    country_index = {code: i for i, code in enumerate(country_codes)}
    country_names = [
        strings.add(ru.get(countries[c].geoname_id, countries[c].name_en)) for c in country_codes
    ]

    keyed = sorted(
        cities,
        key=lambda c: (cell_of(c.lat_micro, c.lon_micro, cell, rows, cols), -c.population, c.geoname_id),
    )
    counts = [0] * (rows * cols)
    for c in keyed:
        counts[cell_of(c.lat_micro, c.lon_micro, cell, rows, cols)] += 1
    offsets = [0]
    for n in counts:
        offsets.append(offsets[-1] + n)

    if len(country_codes) >= NO_COUNTRY:
        raise SystemExit(f"too many countries ({len(country_codes)}) for u16 indices")
    city_names = [ru.get(c.geoname_id, c.name) for c in keyed]
    empty = [c.geoname_id for c, name in zip(keyed, city_names) if not name.strip()]
    if empty:
        raise SystemExit(f"empty city names for geonameids {empty[:10]}")
    names = [strings.add(name) for name in city_names]
    cidx = [country_index.get(c.country_code, NO_COUNTRY) for c in keyed]

    string_offsets = [0]
    for s in strings.items:
        string_offsets.append(string_offsets[-1] + len(s))
    string_bytes = b"".join(strings.items)

    n = len(keyed)
    out = bytearray()
    out += struct.pack(
        "<4sHHIIIIII", MAGIC, VERSION, 0, cell, n, len(country_codes), len(strings.items),
        len(string_bytes), 0,
    )
    if len(out) != HEADER_SIZE:
        raise SystemExit("header size mismatch")
    out += struct.pack(f"<{len(offsets)}I", *offsets)
    out += struct.pack(f"<{n}i", *(c.lat_micro for c in keyed))
    out += struct.pack(f"<{n}i", *(c.lon_micro for c in keyed))
    out += struct.pack(f"<{n}I", *names)
    out += struct.pack(f"<{n}H", *cidx)
    pad4(out)
    out += struct.pack(f"<{len(country_names)}I", *country_names)
    out += struct.pack(f"<{len(string_offsets)}I", *string_offsets)
    out += string_bytes
    data = bytes(out)
    verify(data)
    return data


def _check_offsets(offsets: tuple[int, ...], total: int, what: str) -> None:
    if offsets[0] != 0 or offsets[-1] != total:
        raise SystemExit(f"self-check: {what} do not cover the data")
    if any(b < a for a, b in zip(offsets, offsets[1:])):
        raise SystemExit(f"self-check: {what} not monotonic")


def verify(data: bytes) -> None:
    """Re-read the produced file (header, offsets, total length) before it is written."""
    magic, version, res16, cell, n, c, s, b, res32 = struct.unpack_from("<4sHHIIIIII", data, 0)
    if magic != MAGIC or version != VERSION or res16 or res32:
        raise SystemExit("self-check: bad header")
    cells = (180 * MICRO // cell) * (360 * MICRO // cell)
    pos = HEADER_SIZE
    _check_offsets(struct.unpack_from(f"<{cells + 1}I", data, pos), n, "cell offsets")
    pos += 4 * (cells + 1) + 4 * 3 * n
    country_idx = struct.unpack_from(f"<{n}H", data, pos)
    if any(i != NO_COUNTRY and i >= c for i in country_idx):
        raise SystemExit("self-check: bad country index")
    pos += 2 * n
    pos += -pos % 4
    pos += 4 * c
    string_offsets = struct.unpack_from(f"<{s + 1}I", data, pos)
    _check_offsets(string_offsets, b, "string offsets")
    pos += 4 * (s + 1)
    if pos + b != len(data):
        raise SystemExit("self-check: file length mismatch")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--cache-dir", type=Path, default=DEFAULT_CACHE)
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT)
    parser.add_argument("--cell-deg", type=float, default=1.0)
    parser.add_argument("--offline", action="store_true", help="use cached inputs only")
    args = parser.parse_args()

    meta = download(args.cache_dir, args.offline)
    countries = read_countries(args.cache_dir / "countryInfo.txt")
    cities = read_cities(args.cache_dir / "cities15000.zip")
    ru = read_ru_names(
        args.cache_dir / "alternateNamesV2.zip",
        {c.geoname_id for c in cities},
        {c.geoname_id for c in countries.values()},
    )
    data = build(cities, countries, ru, args.cell_deg)

    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_bytes(data)
    gz = len(gzip.compress(data, compresslevel=9, mtime=0))
    ru_cities = sum(1 for c in cities if c.geoname_id in ru)
    print(f"cities: {len(cities)} (ru names: {ru_cities}), countries: {len(countries)}")
    print(f"wrote {args.out}: {len(data)} bytes raw, {gz} bytes gzip -9")
    print(f"sha256: {hashlib.sha256(data).hexdigest()}")
    for name in FILES:
        print(f"source {name}: Last-Modified {meta.get(name, 'unknown')}")


if __name__ == "__main__":
    main()
