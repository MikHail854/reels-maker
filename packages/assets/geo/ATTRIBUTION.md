# Geo dataset — attribution

`cities.bin` contains data from GeoNames (geonames.org), licensed under
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
The app shows this attribution in its "About" screen (prd 3.10).

## Sources

Downloaded on 2026-12-04 from https://download.geonames.org/export/dump/ (server `Last-Modified`):

| File | Last-Modified |
|---|---|
| `cities15000.zip` | Fri, 04 Dec 2026 02:54:27 GMT |
| `alternateNamesV2.zip` | Fri, 04 Dec 2026 02:59:42 GMT |
| `countryInfo.txt` | Fri, 04 Dec 2026 03:00:00 GMT |

## Changes made (CC BY 4.0 §3(a)(1)(B))

The data was transformed by `tools/geo/build_geo.py` (deterministic: same inputs → byte-identical file):

- Kept from `cities15000` only geonameid, name, coordinates (rounded to microdegrees), country code
  and population (used for ordering only, not stored). Dropped feature codes PPLX (sections of a
  bigger city), PPLH, PPLQ, PPLW (historical/abandoned/destroyed places).
- City names replaced by a Russian alternate name when one exists (preferred > short > other;
  colloquial and historic names skipped); otherwise the GeoNames `name`.
- Country names: the Russian alternate name of the country geonameid (short > preferred > other),
  else the English name from `countryInfo.txt`.
- Re-encoded into a grid-indexed binary format (format v1, 1° cells), documented in
  `tools/geo/build_geo.py` and `packages/core/src/chapters/geo.ts`.

Build result: 31 811 cities (17 781 with a Russian name), 252 countries; 1 240 980 bytes raw,
519 575 bytes gzip -9; sha256 `091b26d1ba0f53d0e4ec0b928275b48591274c1399068b71d25ec77a1983e454`.

## Lookup behaviour (for reference)

Nearest city within 50 km (prd 3.10) → city + country. Otherwise the country of the nearest city
within 300 km (`GEO_COUNTRY_FALLBACK_KM`, not a PRD number: GeoNames has no country polygons, so
the nearest town's country stands in for the point's country; near borders it can be the
neighbouring country) → country only. Otherwise `null` (open sea, uninhabited areas).

## Rebuild

```
python -I -X utf8 tools/geo/build_geo.py            # downloads into tools/geo/.cache/ (git-ignored)
python -I -X utf8 tools/geo/build_geo.py --offline  # reuse the cache
```

Update the dates, counts and hash above after a rebuild.
