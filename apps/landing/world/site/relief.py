# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""relief.py OUT_DIR [RING ...]: the country around the parcel as nested square maps in the building's axes.

Heights come from swissALTIRegio, colour from SWISSIMAGE. Of the map service take the layer ch.swisstopo.swissimage-product,
which is empty abroad: ch.swisstopo.swissimage shows other providers' satellite pictures there. Past the border
(GEO_DATA/ch.json, swissBOUNDARIES3D as GeoJSON in LV95) the colour is invented from the relief. Snow is laid on by height,
slope and aspect. Each ring gives `<ring>-h.npy` (metres above the parcel, bent by the Earth), `<ring>-w.npy` (water) and
`<ring>-c.png`.
"""
import json
import os
import sys

import cv2
import numpy as np
from scipy import ndimage
from shapely.geometry import shape

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "city"))
import frame  # noqa: E402

cv2.setNumThreads(4)

RINGS = {"wide": (250000, 2048), "alps": (75000, 4096), "mid": (24000, 3072), "near": (6000, 3072), "home": (1600, 2048)}
SOURCES = {"r000": 256000, "r00": 128000, "r0": 70000, "r1": 12800}
PHOTOS = {"c0": 70000, "c1": 12800, "c2": 3200}
CENTRE = (2667176.0, 1211953.0)
REACH = 2 * 6371000.0 / 0.87


def read(source, half, x, y, flags=cv2.INTER_LINEAR, fill=0.0):
    """Samples a square LV95 raster centred on CENTRE at local coordinates."""
    e, n = frame.to_lv95(x, y)
    size = source.shape[0]
    u = ((e - CENTRE[0] + half) / (2 * half) * size - 0.5).astype("f4")
    v = ((CENTRE[1] + half - n) / (2 * half) * size - 0.5).astype("f4")
    inside = (u > 1) & (v > 1) & (u < size - 2) & (v < size - 2)
    return cv2.remap(source, u, v, flags, borderMode=cv2.BORDER_CONSTANT, borderValue=fill), inside


def height(half, size):
    """Orthometric height in metres on the local grid, best source first."""
    x, y = frame.grid(-half, -half, half, half, size, size)
    out = None
    for name, reach in sorted(SOURCES.items(), key=lambda s: -s[1]):
        if reach < half * 0.12:
            continue
        source = np.load(f"{frame.DATA}/{name}.npy")
        source = np.where(np.isfinite(source), source, 430).astype("f4")  # outside the model: lowland
        part, inside = read(source, reach, x, y, cv2.INTER_CUBIC if 2 * reach / source.shape[0] > 2 * half / size else cv2.INTER_LINEAR)
        out = part if out is None else np.where(inside, part, out)
    if half <= 1700:
        fine = frame.local_raster("alti", -half, -half, half, half, size, size)
        known = ndimage.binary_erosion(np.abs(fine - out) < 60, iterations=4)
        out = np.where(known, fine, out)
    return out, x, y


def water(h, step):
    """Lakes: flat and larger than about 0.25 km2."""
    spread = ndimage.maximum_filter(h, 3) - ndimage.minimum_filter(h, 3)
    flat = ndimage.binary_opening(spread < 0.12, iterations=1)
    labels, count = ndimage.label(flat)
    area = np.bincount(labels.ravel(), minlength=count + 1) * step * step
    area[0] = 0
    lake = (area > 2.5e5)[labels]
    lake &= (h > 180) & (h != 430)
    level = np.abs(h - frame.LAKE) < 0.25
    if step < 3:
        # Quays and rail yards by the lake are as flat and low as the water: only broad water counts, then its rim.
        core = ndimage.binary_opening(np.abs(h - frame.LAKE) < 0.12, np.ones((3, 3)), iterations=int(22 / step))
        level &= ndimage.binary_dilation(core, iterations=int(16 / step))
        lake &= level | (np.abs(h - frame.LAKE) > 3)
    lake |= level
    return ndimage.binary_closing(ndimage.binary_dilation(lake, iterations=1), iterations=2)


def fractal(size, half, octaves, seed=5):
    """Noise that agrees between rings: octaves are laid out in world metres."""
    out = np.zeros((size, size), "f4")
    for k, metres in enumerate(octaves):
        n = 256
        table = np.random.default_rng(seed + int(metres)).random((n, n)).astype("f4")
        axis = (-half + (np.arange(size) + 0.5) * 2 * half / size) / metres + n / 2
        u, v = np.meshgrid(axis, -axis + n)
        out += (cv2.remap(table, (u % (n - 1)).astype("f4"), (v % (n - 1)).astype("f4"), cv2.INTER_CUBIC) - 0.5) / 1.7 ** k
    return out


def ours(reach, size=2048):
    """Share of a photograph we may show: 0 abroad and up to 600 m inside the border, 1 from 6 km inside."""
    cell = 2 * reach / size
    shown = np.zeros((size, size), "u1")
    with open(f"{frame.DATA}/ch.json", encoding="utf-8") as handle:
        lands = [shape(item["geometry"]) for item in json.load(handle)["results"]]
    corner = np.array([CENTRE[0] - reach, CENTRE[1] + reach])
    for land in lands:
        for part in getattr(land, "geoms", [land]):
            rings = [np.round((np.asarray(ring.coords)[:, :2] - corner) * [1 / cell, -1 / cell]).astype(np.int32) for ring in (part.exterior, *part.interiors)]
            cv2.fillPoly(shown, rings, 1)
    # A frame of its own country, or the edge of the picture would count as border.
    away = cv2.distanceTransform(np.pad(shown, 1, mode="edge"), cv2.DIST_L2, 5)[1:-1, 1:-1] * cell
    share = np.clip((away - 600) / 5400, 0, 1)
    return share * share * (3 - 2 * share)


def colour(name, h, lake, x, y, half, size):
    step = 2 * half / size
    out, known = None, np.zeros(h.shape, "f4")
    for key, reach in sorted(PHOTOS.items(), key=lambda s: -s[1]):
        if reach < half * 0.12:
            continue
        picture = cv2.imread(f"{frame.DATA}/{key}.png")[..., ::-1]
        ratio = 2 * half / size / (2 * reach / picture.shape[0])
        if ratio > 1.5:
            picture = cv2.GaussianBlur(picture, (0, 0), ratio * 0.45)
        part, inside = read(picture, reach, x, y)
        inside &= part.min(-1) < 250
        out = np.where(inside[..., None], part, 0 if out is None else out)
        share = read(ours(reach), reach, x, y)[0] if key == "c0" else 1
        known = np.where(inside, share, known).astype("f4")
        del picture, part, inside, share  # 4096 x 4096 leaves no room for old copies
    linear = (out.astype("f4") / 255) ** 2.2
    del out
    gy, gx = np.gradient(h, step)
    slope = np.hypot(gx, gy)
    north = gy / np.maximum(slope, 0.05) * np.clip(slope, 0, 1)  # rows run south, so uphill to the south is +
    noise = fractal(size, half, (6000, 1500, 400, 120, 40))
    # Beyond the photographs: meadow, forest and rock by height.
    guess = np.where((h > 1700)[..., None], np.array([0.17, 0.16, 0.14], "f4"), np.where((noise + slope * 0.5 > 0.12)[..., None], np.array([0.018, 0.035, 0.014], "f4"), np.array([0.06, 0.10, 0.03], "f4")))
    linear *= known[..., None]
    guess *= (1 - known)[..., None]
    linear += guess
    del guess
    # High summer: snow lasts only on the high peaks, lower down on their north faces.
    line = h + 260 * north + 300 * noise
    snow = np.clip((line - 2400) / 420, 0, 1) * np.clip((1.35 - slope + 0.35 * noise) / 0.45, 0, 1)
    dark = linear.mean(-1)
    forest = (dark < 0.05) & (h < 1900)
    snow = np.where(forest, snow * 0.35, snow) * ~lake
    snow = snow[..., None]
    linear = linear * (1 - snow) + np.array([0.80, 0.83, 0.88], "f4") * (0.92 + 0.12 * noise[..., None]) * snow
    grass = np.clip((linear[..., 1] / np.maximum(linear[..., 0], 1e-3) - 1.15) / 0.5, 0, 1)[..., None] * (1 - snow)
    linear = linear * (1 - 0.35 * grass) + linear.mean(-1, keepdims=True) * np.array([1.15, 1.02, 0.72], "f4") * 0.35 * grass
    linear = np.where(lake[..., None], np.array([0.012, 0.035, 0.040], "f4"), linear)
    return linear, snow[..., 0]


def main():
    out = sys.argv[1]
    for name, (half, size) in RINGS.items():
        if len(sys.argv) > 2 and name not in sys.argv[2:]:
            continue
        h, x, y = height(half, size)
        lake = water(h, 2 * half / size)
        linear, snow = colour(name, h, lake, x, y, half, size)
        bent = h - frame.H0 - (x * x + y * y) / REACH
        np.save(f"{out}/{name}-h.npy", bent.astype("f4"))
        np.save(f"{out}/{name}-w.npy", lake)
        srgb = np.clip(np.where(linear < 0.0031308, linear * 12.92, 1.055 * np.maximum(linear, 1e-6) ** (1 / 2.4) - 0.055), 0, 1)
        cv2.imwrite(f"{out}/{name}-c.png", (srgb[..., ::-1] * 255 + 0.5).astype("u1"))
        print(name, h.min(), h.max(), lake.mean(), snow.mean(), flush=True)


if __name__ == "__main__":
    main()
