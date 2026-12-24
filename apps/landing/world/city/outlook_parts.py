# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""outlook_parts.py SITE_WORK CITY_WORK: what `outlook.py` needs from the open data, as plain arrays.

Writes CITY_WORK/outlook.npz: close terrain, houses on both shores, trees and moored boats.
"""
import os
import sys

import cv2
import numpy as np
from scipy import ndimage

import frame
import plot_shapes

LAKE = frame.LAKE - frame.H0
# Plaster by a roll of the dice, from one tone to another: the same table as `render` in src/world/levels/city/houses.ts.
PLASTER = ((0.26, (0.58, 0.56, 0.52), (0.68, 0.67, 0.64)), (0.44, (0.60, 0.50, 0.32), (0.62, 0.56, 0.43)),
           (0.62, (0.31, 0.295, 0.27), (0.45, 0.43, 0.39)), (0.77, (0.46, 0.31, 0.15), (0.54, 0.41, 0.24)),
           (0.86, (0.47, 0.30, 0.23), (0.55, 0.42, 0.35)), (0.93, (0.33, 0.36, 0.29), (0.44, 0.46, 0.40)),
           (1.01, (0.205, 0.110, 0.082), (0.275, 0.170, 0.128)))


def plaster(dice):
    """Linear wall colours for rolls in 0..1."""
    dice = np.asarray(dice, "f8")
    row = np.searchsorted([p[0] for p in PLASTER], dice, side="right")
    a, b = (np.array([p[k] for p in PLASTER])[row] for k in (1, 2))
    return a + (b - a) * np.mod(dice * 37, 1)[..., None]


def terrain(half, count):
    """Heights on a grid, rows north to south, the lake bed well below the water."""
    z = frame.local_raster("alti", -half, -half, half, half, count, count) - frame.H0
    wet = ndimage.binary_opening(z < LAKE + 0.1)
    return np.where(wet, LAKE - 3.0, z).astype("f4")


def sample(folder, ring, half, x, y):
    picture = cv2.imread(f"{folder}/{ring}-c.png")[..., ::-1]
    picture = cv2.GaussianBlur(picture, (0, 0), 1.2)
    size = picture.shape[0]
    c = np.clip(((x + half) / (2 * half) * size).astype(int), 0, size - 1)
    r = np.clip(((half - y) / (2 * half) * size).astype(int), 0, size - 1)
    return (picture[r, c] / 255.0) ** 2.2


def far_houses(site, radius=3000, inside=700):
    """Houses beyond the modelled quarter: triangles with one colour each."""
    rng = np.random.default_rng(8)
    builds = [b for b in frame.buildings(radius) if max(abs(b["centre"][0]), abs(b["centre"][1])) >= inside]
    centre = np.array([b["centre"] for b in builds])
    roofs = sample(site, "near", 6000, centre[:, 0], centre[:, 1])
    points, colours = [], []
    for build, roof in zip(builds, roofs):
        drop = (build["centre"][0] ** 2 + build["centre"][1] ** 2) / (2 * 6371000 / 0.87)
        wall = plaster(rng.random()) * rng.uniform(0.62, 0.95)
        for layer, colour in (("Roof", np.clip(roof, 0.03, 0.42)), ("Wall", wall)):
            tri = build[layer] - [0, 0, drop]
            points.append(tri)
            colours.append(np.repeat(colour[None], len(tri), 0))
    return np.concatenate(points).astype("f4"), np.concatenate(colours).astype("f4")


def moored(x0=60.0, y0=-215.0, x1=190.0, y1=-48.0, step=0.2):
    """Boats at their moorings on the photograph: x, y, length, width, heading (radians), r, g, b."""
    w, h = int((x1 - x0) / step), int((y1 - y0) / step)
    photo = frame.local_raster("dop", x0, y0, x1, y1, w, h, cv2.INTER_AREA)
    linear = (photo.astype("f4") / 255) ** 2.2
    ground = frame.local_raster("alti", x0, y0, x1, y1, w, h) - frame.H0
    wet = ndimage.binary_erosion(ground < LAKE + 0.1, iterations=8)
    bright = np.maximum(linear[..., 0], np.maximum(linear[..., 1] * 0.7, linear[..., 2] * 0.75))
    # Opening parts the hulls from ropes, posts and the thin jetties between them.
    solid = ndimage.binary_opening((bright > 0.16) & wet, np.ones((5, 5)))
    labels, count = ndimage.label(solid)
    rows = []
    for k in range(1, count + 1):
        r, c = np.nonzero(labels == k)
        if len(r) * step * step < 5:
            continue
        x, y = x0 + (c + 0.5) * step, y1 - (r + 0.5) * step
        spread, axes = np.linalg.eigh(np.cov(np.stack([x, y])))
        length, width = 4 * np.sqrt(spread[1]), 4 * np.sqrt(spread[0])
        if not 4 < length < 14 or not 1.2 < width < 5:
            continue
        rows.append([x.mean(), y.mean(), length, width, np.arctan2(axes[1, 1], axes[0, 1]), *linear[r, c].mean(0)])
    return np.array(rows, "f4")


def main():
    site, city = sys.argv[1:3]
    old = f"{city}/outlook.npz"
    if os.environ.get("KEEP_FAR") and os.path.exists(old):
        with np.load(old) as before:
            points, colours = before["far"], before["far_colour"]
    else:
        points, colours = far_houses(site)
    quarter = np.load(f"{city}/houses.npz")
    boats = moored()
    trees = plot_shapes.trees(np.load(f"{city}/quarter.npz")["trees"])
    # Their stems come with the grown trees.
    garden, garden_tone = plot_shapes.everything(trees[:0], hedges=False)
    np.savez(f"{city}/outlook.npz", close=terrain(102.4, 410), round=terrain(409.6, 820), far=points, far_colour=colours,
             walls=quarter["walls"].astype("f4"), bay=quarter["bay"].astype("f4"), kind=quarter["kind"], tint=plaster(quarter["tint"]).astype("f4"),
             roofs=quarter["roofs"].astype("f4"), roof_tone=quarter["roof_tone"], trees=trees, boats=boats,
             garden=garden.astype("f4"), garden_tone=garden_tone.astype("f4"))
    print("outlook", len(points), "far triangles,", len(boats), "boats", os.path.getsize(f"{city}/outlook.npz") >> 20, "MB")


if __name__ == "__main__":
    main()
