#!/usr/bin/env python3
# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""Write rust/export/src/parquet_bos_projjson.json: the PROJJSON definitions
the GeoParquet footprint export writes as `geo.columns.Footprint.crs`.

GeoParquet requires a full PROJJSON CRS there; PROJ (so GDAL, GeoPandas and
DuckDB spatial) rejects one that only names an `id`. The UTM CRSs of WGS 84,
ETRS89 and NAD83 are built in Rust from their zone and need only the three
geographic base CRSs below; every other code needs a row here.

Rows: the EPSG names the resolver knows (`EPSG_NAMES` in
rust/export/src/crs_epsg_forms.rs), the non-UTM codes of the test corpus, and
a few national grids. A code missing here is written as `crs: null`.

Usage (needs pyproj): python3 scripts/generate-geoparquet-projjson.py
"""

import json
import pathlib

import pyproj

# Base CRSs of the UTM CRSs built in Rust (`Datum::geographic_code`).
UTM_BASES = [4326, 4258, 4269]

CODES = [
    # EPSG_NAMES (a test fails when one has no row)
    2056, 21781, 27700, 28992, 32119, 3857, 2193,
    # Test corpus
    3065, 28356, 31467,
    # National grids
    2154, 3006, 3067, 7856, 31468,
]

OUT = pathlib.Path(__file__).resolve().parent.parent / "rust/export/src/parquet_bos_projjson.json"

# Usage extent and scope: descriptive, not part of the CRS definition.
USAGE_KEYS = ("$schema", "scope", "area", "bbox", "usages", "remarks")


def strip(obj):
    return {k: v for k, v in obj.items() if k not in USAGE_KEYS}


def main():
    version = pyproj.database.get_database_metadata("EPSG.VERSION")
    bases = {}
    crs = {}
    for code in UTM_BASES:
        # As a nested `base_crs` writes it: without the top-level `type`.
        base = json.loads(pyproj.CRS.from_epsg(code).to_json())
        base.pop("type")
        bases[str(code)] = strip(base)
    for code in CODES:
        full = json.loads(pyproj.CRS.from_epsg(code).to_json())
        assert full["type"] == "ProjectedCRS", code
        base = full["base_crs"]
        base_code = base["id"]["code"]
        bases.setdefault(str(base_code), strip(base))
        crs[str(code)] = {
            "name": full["name"],
            "base_crs": base_code,
            "conversion": full["conversion"],
            "coordinate_system": full["coordinate_system"],
        }
    compact = lambda v: json.dumps(v, separators=(",", ":"), ensure_ascii=False)
    # One row per line, by code, so a regeneration diffs row by row.
    rows = lambda d: ",\n".join(f"{compact(k)}:{compact(d[k])}" for k in sorted(d, key=int))
    source = compact(f"EPSG {version} via PROJ {pyproj.proj_version_str}")
    lines = [f'{{"source":{source},', '"base_crs":{', rows(bases), '},"crs":{', rows(crs), "}}"]
    OUT.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"wrote {OUT} ({OUT.stat().st_size} bytes, {len(crs)} CRSs, {len(bases)} base CRSs)")


if __name__ == "__main__":
    main()
