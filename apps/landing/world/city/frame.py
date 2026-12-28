# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""The parcel's place on Earth, and swisstopo rasters and buildings read in the building's own axes.

Local axes are those of ../anchors.json: metres, x along the long side, y towards the hill, z up, origin at the
centre of the ground floor. LV95 is turned by THETA (counter-clockwise) to get there. GEO_DATA names the folder
holding the downloads: alti/ surf/ dop/ (GeoTIFF tiles) and bld3/ (geodatabases).
"""
import glob
import math
import os
import re

import cv2
import numpy as np
import rasterio
from rasterio.windows import from_bounds

E0, N0, H0 = 2667176.0, 1211953.0, 435.0
THETA = math.radians(1.5)
LAKE = 433.55
DATA = os.environ.get("GEO_DATA", "dl")
COS, SIN = math.cos(THETA), math.sin(THETA)


def to_local(e, n):
    dx, dy = np.asarray(e) - E0, np.asarray(n) - N0
    return dx * COS + dy * SIN, -dx * SIN + dy * COS


def to_lv95(x, y):
    x, y = np.asarray(x), np.asarray(y)
    return E0 + x * COS - y * SIN, N0 + x * SIN + y * COS


def grid(x0, y0, x1, y1, width, height):
    """Local coordinates of pixel centres, first row at the top (y1), like an image."""
    xs = x0 + (np.arange(width) + 0.5) * (x1 - x0) / width
    ys = y1 - (np.arange(height) + 0.5) * (y1 - y0) / height
    return np.meshgrid(xs, ys)


def window(kind, e0, n0, e1, n1, step):
    """Mosaic of the 1 km tiles of `kind` over a bounding box at `step` metres. First row is north."""
    width, height = int(round((e1 - e0) / step)), int(round((n1 - n0) / step))
    out = None
    for path in sorted(glob.glob(f"{DATA}/{kind}/*.tif")):
        east, north = (int(v) * 1000 for v in re.search(r"_(\d{4})-(\d{4})_", path).groups())
        a, b, c, d = max(e0, east), max(n0, north), min(e1, east + 1000), min(n1, north + 1000)
        if a >= c or b >= d:
            continue
        with rasterio.open(path) as src:
            shape = (int(round((d - b) / step)), int(round((c - a) / step)))
            part = src.read(window=from_bounds(a, b, c, d, src.transform), out_shape=(src.count, *shape),
                            resampling=rasterio.enums.Resampling.average, boundless=False)
        if out is None:
            out = np.full((part.shape[0], height, width), np.nan if part.dtype.kind == "f" else 0, dtype=part.dtype)
        row, col = int(round((n1 - d) / step)), int(round((a - e0) / step))
        out[:, row:row + shape[0], col:col + shape[1]] = part
    return np.moveaxis(out, 0, -1).squeeze()


def local_raster(kind, x0, y0, x1, y1, width, height, interpolation=cv2.INTER_LINEAR):
    """`kind` resampled into the building's axes; image rows run from y1 down to y0."""
    x, y = grid(x0, y0, x1, y1, width, height)
    e, n = to_lv95(x, y)
    native = 0.1 if kind == "dop" else 0.5
    step = max(native, (x1 - x0) / width / 1.0)
    pad = 4 * step
    e0, n0 = math.floor((e.min() - pad) / step) * step, math.floor((n.min() - pad) / step) * step
    e1, n1 = math.ceil((e.max() + pad) / step) * step, math.ceil((n.max() + pad) / step) * step
    source = window(kind, e0, n0, e1, n1, step)
    if source.dtype.kind == "f":
        source = np.where(np.isfinite(source) & (source > 0) & (source < 9000), source, LAKE).astype("f4")
    u = ((e - e0) / step - 0.5).astype("f4")
    v = ((n1 - n) / step - 0.5).astype("f4")
    return cv2.remap(source, u, v, interpolation, borderMode=cv2.BORDER_REPLICATE)


def buildings(radius):
    """Every building whose centre lies within `radius` of the parcel: roof and wall triangles, local metres."""
    import fiona
    e0, n0, e1, n1 = E0 - radius, N0 - radius, E0 + radius, N0 + radius
    found = {}
    for path in sorted(glob.glob(f"{DATA}/bld3/*.gdb.zip")):
        sheet = re.search(r"_(\d{4}-\d{2})_", path).group(1)
        base = f"zip://{path}!swissBUILDINGS3D_3-0_{sheet}.gdb"
        for layer in ("Roof", "Wall"):
            with fiona.open(base, layer=layer) as src:
                for item in src.filter(bbox=(e0, n0, e1, n1)):
                    props = item["properties"]
                    triangles = np.array([ring[0][:3] for ring in item["geometry"]["coordinates"]], dtype="f8")
                    x, y = to_local(triangles[..., 0], triangles[..., 1])
                    entry = found.setdefault(props["UUID"], {"kind": props["OBJEKTART"], "Roof": [], "Wall": [], "egid": props["EGID"]})
                    entry[layer].append(np.stack([x, y, triangles[..., 2] - H0], -1))
    out = []
    for uuid, entry in found.items():
        for layer in ("Roof", "Wall"):
            entry[layer] = np.concatenate(entry[layer]) if entry[layer] else np.zeros((0, 3, 3))
        points = np.concatenate([entry["Roof"], entry["Wall"]]).reshape(-1, 3)
        centre = (points.min(0) + points.max(0)) / 2
        if math.hypot(centre[0], centre[1]) < radius:
            entry.update(uuid=uuid, centre=centre, low=points.min(0), high=points.max(0))
            out.append(entry)
    return out
