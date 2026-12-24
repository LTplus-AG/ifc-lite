# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""Makes the room's own tiling textures from CC0 sources. python space_textures.py TEX_DIR (needs numpy, pillow)

floor: 3.4 m of oiled oak boards; each row is a shifted, slightly retoned source row, so the repeat does not show.
larch: planed larch without board gaps, for window frames and boards.
steel: iron-mica paint put on with a brush; galv: spiral duct sheet; sheet-*: drawings for the table and the wall.
"""
import os
import sys

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

out = sys.argv[1]
rng = np.random.default_rng(7)


def load(name):
    return np.asarray(Image.open(os.path.join(out, name)).convert("RGB")).astype(np.float32) / 255


def save(name, a):
    Image.fromarray((np.clip(a, 0, 1) * 255 + 0.5).astype(np.uint8)).save(os.path.join(out, name), quality=95)


def smooth_noise(size, cells, seed):
    """Tileable value noise, 0..1. `cells` is (rows, columns)."""
    g = np.random.default_rng(seed).random(cells).astype(np.float32)
    g = np.concatenate([g[-2:], g, g[:2]], 0)
    g = np.concatenate([g[:, -2:], g, g[:, :2]], 1)
    big = Image.fromarray(g, "F").resize((round(size * (cells[1] + 4) / cells[1]), round(size * (cells[0] + 4) / cells[0])), Image.BICUBIC)
    y, x = round(size * 2 / cells[0]), round(size * 2 / cells[1])
    return np.asarray(big)[y:y + size, x:x + size]


def normal_from(height, strength):
    dx = (np.roll(height, -1, 1) - np.roll(height, 1, 1)) * strength
    dy = (np.roll(height, -1, 0) - np.roll(height, 1, 0)) * strength
    n = np.stack([-dx, dy, np.ones_like(dx)], -1)
    return n / np.linalg.norm(n, axis=-1, keepdims=True) * 0.5 + 0.5


# Floor: 8 source rows of 212.5 mm become 16.
src = {k: load(f"laminate_floor_02_{k}.jpg") for k in ("Diffuse", "Rough", "nor_gl")}
size = src["Diffuse"].shape[0]
edges = [round((39 / 600 + i / 8) * size) for i in range(9)]
# Where each source row has its butt joint, measured on the photo (share of the tile width).
JOINTS = [36 / 600, 545 / 600, 452 / 600, 349 / 600, 540 / 600, 450 / 600, 361 / 600, 124 / 600]
rows = {k: [] for k in src}
for i in range(16):
    # Two whole boards per row, cut at their joints, then the row slides so no two joints line up.
    pair = [int(r) for r in rng.choice(8, 2, replace=False)]
    slide = int((i * 0.382 % 1) * 2 * size)
    parts = {k: [] for k in src}
    for j in pair:
        light = 1 + rng.normal(0, 0.05)
        warm = np.array([1 + rng.normal(0, 0.012), 1, 1 - abs(rng.normal(0, 0.03))], np.float32)
        for k, a in src.items():
            band = np.take(a, range(edges[j], edges[j] + size // 8), axis=0, mode="wrap")
            band = np.roll(band, -round(JOINTS[j] * size), 1)
            parts[k].append(band * light * warm if k == "Diffuse" else band)
    for k in src:
        rows[k].append(np.roll(np.concatenate(parts[k], 1), slide, 1))
for k in src:
    tile = (np.clip(np.concatenate(rows[k], 0), 0, 1) * 255).astype(np.uint8)
    save(f"floor_{k}.jpg", np.asarray(Image.fromarray(tile).resize((2048, 2048), Image.LANCZOS)) / 255)

# Larch: board faces of the cedar source without their gaps, lighter and redder, knots kept.
src = {k: load(f"hinoki_planks_{k}.jpg") for k in ("Diffuse", "Rough", "nor_gl")}
size = src["Diffuse"].shape[0]
dark = src["Diffuse"].mean((1, 2))
gaps = [i for i in range(1, size - 1) if dark[i] == dark[max(0, i - 50):i + 50].min() and dark[i] < np.median(dark) * 0.86]
print("board gaps", len(gaps))
for k, a in src.items():
    bands = [a[g0 + 12:g1 - 12] for g0, g1 in zip(gaps, gaps[1:]) if g1 - g0 > 60]
    tile = np.concatenate(bands, 0)
    if k == "Diffuse":
        tile = np.clip(tile * np.array([1.18, 1.05, 0.88]) + 0.02, 0, 1)
    save(f"larch_{k}.jpg", np.asarray(Image.fromarray((tile * 255).astype(np.uint8)).resize((2048, 2048), Image.LANCZOS)) / 255)

# Steel: brushed iron-mica paint, 0.6 m. Strokes run along U.
s = 2048
fine = smooth_noise(s, (900, 14), 1) * 0.5 + smooth_noise(s, (420, 6), 2) * 0.3 + smooth_noise(s, (160, 4), 3) * 0.2
peel = smooth_noise(s, (170, 170), 4) * 0.6 + smooth_noise(s, (80, 80), 5) * 0.4
flake = np.random.default_rng(6).random((s, s)).astype(np.float32)
cloud = smooth_noise(s, (7, 5), 8)
height = fine * 0.75 + peel * 0.5
base = np.array([0.0905, 0.0925, 0.0950], np.float32)
lin = base * (0.82 + 0.22 * fine + 0.16 * cloud + 0.10 * (flake - 0.5))[..., None] * 0.95
save("steel_Diffuse.jpg", np.where(lin <= 0.0031308, lin * 12.92, 1.055 * np.power(np.maximum(lin, 1e-5), 1 / 2.4) - 0.055))
rough = 0.40 + 0.16 * fine + 0.10 * (cloud - 0.5) + 0.05 * flake
save("steel_Rough.jpg", np.repeat(rough[..., None], 3, 2))
save("steel_nor_gl.jpg", normal_from(height, 1.5))

# Galvanised spiral duct: a lock seam every 0.1 m of length, dull spangle.
seam = np.zeros((s, s), np.float32)
yy, xx = np.mgrid[0:s, 0:s].astype(np.float32) / s
phase = ((xx * 8 + yy) % 1 - 0.5) * 0.1
seam = np.exp(-((phase / 0.0022) ** 2)) + 0.5 * np.exp(-(((phase - 0.006) / 0.0016) ** 2))
spangle = smooth_noise(s, (90, 90), 11) * 0.6 + smooth_noise(s, (30, 30), 12) * 0.4
lin = np.array([0.50, 0.515, 0.525], np.float32) * (0.82 + 0.34 * (spangle - 0.35) - 0.12 * np.clip(seam, 0, 1))[..., None]
save("galv_Diffuse.jpg", 1.055 * np.power(np.clip(lin, 1e-5, 1), 1 / 2.4) - 0.055)
save("galv_Rough.jpg", np.repeat((0.34 + 0.22 * spangle)[..., None], 3, 2))
save("galv_nor_gl.jpg", normal_from(seam * 1.2 + smooth_noise(s, (9, 9), 13) * 1.5, 4.0))
