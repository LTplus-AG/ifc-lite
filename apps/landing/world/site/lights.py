# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""lights.py OUT_DIR [near] [wide]: where the lamps are, from the swisstopo base vector tiles (GEO_DATA/vt/Z_X_Y.pbf)
and swissTLMRegio (GEO_DATA/tlmr/).

`lights-near.npy`: street lamps and windows within 27 km. `lights-wide.npy`: towns within 250 km. Rows are
x, y (building axes, metres), strength 0..1, warmth 0..1.
"""
import glob
import math
import os
import re
import sys

import mapbox_vector_tile
import numpy as np
from pyproj import Transformer
from shapely import contains_xy, prepare
from shapely.geometry import shape
from shapely.ops import unary_union

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "city"))
import frame  # noqa: E402

TO_LV95 = Transformer.from_crs(3857, 2056, always_xy=True)
WORLD = 20037508.342789244
# Metres between lamps and their strength, by class of road.
ROADS = {"motorway": (150, 0.35), "trunk": (90, 0.5), "primary": (42, 0.95), "secondary": (42, 0.8), "tertiary": (45, 0.65), "minor": (52, 0.5), "service": (70, 0.35)}


def tiles(zoom):
    for path in glob.glob(f"{frame.DATA}/vt/{zoom}_*.pbf"):
        z, x, y = (int(v) for v in re.findall(r"\d+", os.path.basename(path))[:3])
        size = 2 * WORLD / 2 ** z
        with open(path, "rb") as handle:
            data = mapbox_vector_tile.decode(handle.read())

        def local(points, extent, x=x, y=y, size=size):
            p = np.asarray(points, dtype="f8")
            e, n = TO_LV95.transform(-WORLD + (x + p[:, 0] / extent) * size, WORLD - (y + 1 - p[:, 1] / extent) * size)
            return np.stack(frame.to_local(e, n), 1)
        yield data, local


def polygons(data, local, layer, wanted):
    if layer not in data:
        return
    extent = data[layer]["extent"]
    for item in data[layer]["features"]:
        if item["properties"].get("class") not in wanted:
            continue
        geometry = shape(item["geometry"])
        for part in getattr(geometry, "geoms", [geometry]):
            if part.geom_type == "Polygon" and part.area > 0:
                yield shape({"type": "Polygon", "coordinates": [local(part.exterior.coords, extent)]}).buffer(0)


def along(line, spacing, rng):
    step = np.hypot(*np.diff(line, axis=0).T)
    total = np.concatenate([[0], np.cumsum(step)])
    at = np.arange(rng.uniform(0, spacing), total[-1], spacing)
    return np.stack([np.interp(at, total, line[:, k]) for k in (0, 1)], 1)


def near(rng):
    rows = []
    for zoom, inner, outer in ((14, 0, 11500), (13, 11500, 26500)):
        for data, local in tiles(zoom):
            homes = unary_union(list(polygons(data, local, "landuse", {"residential", "industrial", "commercial", "school", "hospital"})))
            prepare(homes)
            layer = data.get("transportation")
            if not layer or homes.is_empty:
                continue
            for item in layer["features"]:
                kind = item["properties"].get("class")
                if kind not in ROADS or item["geometry"]["type"] not in ("LineString", "MultiLineString"):
                    continue
                spacing, strength = ROADS[kind]
                lines = item["geometry"]["coordinates"]
                for line in [lines] if item["geometry"]["type"] == "LineString" else lines:
                    p = along(local(line, layer["extent"]), spacing if zoom == 14 else spacing * 1.6, rng)
                    if not len(p):
                        continue
                    r = np.maximum(abs(p[:, 0]), abs(p[:, 1]))
                    inside = contains_xy(homes, p[:, 0], p[:, 1])
                    lit = (r >= inner) & (r < outer) & (inside | ((kind in ("motorway", "primary")) & (rng.random(len(p)) < 0.35)))
                    n = int(lit.sum())
                    rows.append(np.stack([p[lit, 0], p[lit, 1], strength * rng.lognormal(0, 0.45, n), rng.beta(3, 2, n)], 1))
                    # Windows and yards beside the street.
                    extra = lit & inside & (rng.random(len(p)) < 0.35)
                    q = p[extra] + rng.normal(0, 22, (int(extra.sum()), 2))
                    rows.append(np.stack([q[:, 0], q[:, 1], 0.3 * rng.lognormal(0, 0.7, len(q)), rng.beta(2, 3, len(q))], 1))
    return np.concatenate(rows)


def wide(rng, count=30000):
    """Lamps in every settlement of swissTLMRegio, which reaches into the neighbouring countries."""
    import pyogrio
    frames = pyogrio.read_dataframe(f"{frame.DATA}/tlmr/swissTLMRegio_Product_LV95.gpkg", layer="tlmregio_landcover_landcover",
                                    columns=["objval"], where="objval IN ('Siedl', 'Stadtzentr')", force_2d=True)
    parts = [p for g in frames.geometry for p in getattr(g, "geoms", [g])]
    area = np.array([p.area for p in parts])
    mean = count * area ** 0.95 / (area ** 0.95).sum()
    share = np.floor(mean + rng.random(len(parts))).astype(int)
    rows = []
    for part, n in zip(parts, share):
        if not n:
            continue
        x0, y0, x1, y1 = part.bounds
        p = rng.uniform((x0, y0), (x1, y1), (n * 14, 2))
        p = p[contains_xy(part, p[:, 0], p[:, 1])][:n]
        rows.append(np.stack([*frame.to_local(p[:, 0], p[:, 1]), 0.55 * rng.lognormal(0, 0.6, len(p)), rng.beta(3, 2, len(p))], 1))
    out = np.concatenate(rows)
    return out[np.maximum(abs(out[:, 0]), abs(out[:, 1])) < 249000]


if __name__ == "__main__":
    generator = np.random.default_rng(11)
    for name, make in (("near", near), ("wide", wide)):
        if len(sys.argv) > 2 and name not in sys.argv[2:]:
            continue
        rows = make(generator)
        rows[:, 2] = np.clip(rows[:, 2], 0.05, 2) / 2
        np.save(os.path.join(sys.argv[1], f"lights-{name}.npy"), rows.astype("f4"))
        print(name, len(rows), math.floor(np.abs(rows[:, :2]).max()))
