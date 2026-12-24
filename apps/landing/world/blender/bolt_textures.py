# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""Draws the bolt's surface maps from numbers alone: scratches, zinc, raised marks, mica paint, torque seal. No photographs.

    uv run --with numpy --with scipy --with pillow python world/blender/bolt_textures.py OUT_DIR [grain,seal,...]

Blender and the page read the same files, so the still and the live picture agree. Slopes are stored as
0.5 + slope / (2 * RANGE) in red and green; blue is a mask that each function describes.
"""
import os
import sys

import numpy as np
from PIL import Image
from scipy import ndimage

RANGE = 1.0
out = sys.argv[1] if len(sys.argv) > 1 else "."
os.makedirs(out, exist_ok=True)


def fbm(size, rng, low, high, falloff=1.0, stretch=(1.0, 1.0)):
    """Tiling noise with energy between `low` and `high` cycles per tile, mean 0, deviation 1."""
    f = np.fft.fftfreq(size, 1 / size)
    fx, fy = np.meshgrid(f * stretch[0], f * stretch[1])
    r = np.hypot(fx, fy)
    band = np.where((r >= low) & (r <= high), 1 / np.maximum(r, 1e-6) ** falloff, 0)
    field = np.fft.ifft2(band * np.exp(2j * np.pi * rng.random((size, size)))).real
    return (field - field.mean()) / field.std()


def step(x, lo, hi):
    t = np.clip((x - lo) / (hi - lo), 0, 1)
    return t * t * (3 - 2 * t)


def slopes(height, pixel):
    """dh/du and dh/dv of a tiling height in mm; v runs down the image."""
    du = (np.roll(height, -1, 1) - np.roll(height, 1, 1)) / (2 * pixel)
    dv = (np.roll(height, -1, 0) - np.roll(height, 1, 0)) / (2 * pixel)
    return du, dv


def save(name, du, dv, mask):
    enc = lambda s: np.clip(0.5 + s / (2 * RANGE), 0, 1)  # noqa: E731
    rgb = np.stack([enc(du), enc(dv), np.clip(mask, 0, 1)], -1)
    Image.fromarray((rgb * 255 + 0.5).astype(np.uint8)).save(os.path.join(out, name + ".png"))
    print(name, rgb.shape, "slope 99%", np.percentile(np.hypot(du, dv), 99).round(3))


def scratches(size, tile, rng, count, width, length, depth, bend=0.15, angles=None):
    """V grooves with a raised burr, wrapped round the tile. Returns height in mm and the bare-metal mask."""
    height, bare = np.zeros((size, size)), np.zeros((size, size))
    px = tile / size
    for _ in range(count):
        w = rng.uniform(*width) / px
        n = int(rng.uniform(*length) / px)
        a = rng.uniform(0, np.pi) if angles is None else rng.choice(angles) + rng.normal(0, 0.12)
        d = rng.uniform(*depth)
        x0, y0, k = rng.uniform(0, size), rng.uniform(0, size), rng.normal(0, bend) / max(n, 1)
        t = np.arange(0, n, 0.5)
        x = x0 + np.cos(a) * t - np.sin(a) * k * t * t / 2
        y = y0 + np.sin(a) * t + np.cos(a) * k * t * t / 2
        reach = int(np.ceil(w * 2.2)) + 1
        nx, ny = -np.sin(a + k * t), np.cos(a + k * t)
        taper = np.sin(np.pi * np.clip(t / n, 0, 1)) ** 0.35 * (0.75 + 0.25 * np.sin(t * 0.05 + a * 9))
        for o in np.arange(-reach, reach + 0.01, 0.5):
            r = abs(o) / w
            profile = -np.maximum(1 - r, 0) + 0.38 * np.exp(-(((r - 1.25) / 0.33) ** 2))
            ix = np.round(x + nx * o).astype(int) % size
            iy = np.round(y + ny * o).astype(int) % size
            value = profile * d * taper
            if profile < 0:
                height[iy, ix] = np.minimum(height[iy, ix], value)
                bare[iy, ix] = np.maximum(bare[iy, ix], taper * min(1.0, (1 - r) * 1.6))
            else:
                height[iy, ix] = np.where(height[iy, ix] < 0, height[iy, ix], np.maximum(height[iy, ix], value))
    return ndimage.gaussian_filter(height, 0.7, mode="wrap"), ndimage.gaussian_filter(bare, 0.6, mode="wrap")


def micro():
    """8 mm tile. Fine scratches over the grain of the zinc; blue is where a scratch laid the metal bare."""
    size, tile, rng = 1024, 8.0, np.random.default_rng(20)
    fine, bare_a = scratches(size, tile, rng, 260, (0.012, 0.028), (0.5, 3.5), (0.002, 0.006))
    deep, bare_b = scratches(size, tile, rng, 26, (0.035, 0.075), (1.5, 6.5), (0.012, 0.026), 0.1)
    grain = 0.0016 * fbm(size, rng, 24, 260, 1.1) + 0.0035 * fbm(size, rng, 5, 30, 1.2)
    pits = -0.012 * step(fbm(size, rng, 20, 70, 0.6), 2.3, 3.4)
    du, dv = slopes(fine + deep + grain + pits, tile / size)
    save("bolt-micro", du, dv, np.maximum(bare_a * 0.55, bare_b))


def grain():
    """8 mm tile. The same zinc as the eye sees it at arm's length: grain, pits and tiny nicks, no line longer than 0.9 mm."""
    size, tile, rng = 1024, 8.0, np.random.default_rng(31)
    nicks, bare = scratches(size, tile, rng, 70, (0.012, 0.026), (0.15, 0.9), (0.001, 0.003), 0.3)
    skin = 0.0017 * fbm(size, rng, 24, 260, 1.1) + 0.0038 * fbm(size, rng, 5, 30, 1.2)
    pits = -0.010 * step(fbm(size, rng, 20, 70, 0.6), 2.4, 3.5)
    du, dv = slopes(nicks + skin + pits, tile / size)
    save("bolt-grain", du, dv, bare * 0.5)


# A flat's surface coordinate starts 13.7 mm after its neighbour's, so three flats fill a tile of 41.1 mm. In each third
# the corners lie at 5.04 and 8.66 mm, and what stands between them shows beside both corners.
FLATS = (3 * 13.7, 12.5)


def wrench():
    """Where the socket slipped: a few short parallel marks beside the corners of the flats. Blue is bare metal."""
    width, height = 1024, 312
    px, rng = FLATS[0] / width, np.random.default_rng(12)
    h, bare = np.zeros((height, width)), np.zeros((height, width))
    yy, xx = np.mgrid[0:height, 0:width] * px
    for third in range(3):
        for corner, inward in ((5.04, 1), (8.66, -1)):
            for _ in range(rng.integers(1, 3)):
                x0 = third * 13.7 + corner + inward * rng.uniform(0.15, 0.5)
                y0, lean = rng.uniform(3.0, 8.6), rng.normal(0, 0.09)
                for k in range(rng.integers(2, 5)):
                    long, w, deep = rng.uniform(0.7, 2.3), rng.uniform(0.035, 0.09), rng.uniform(0.002, 0.007)
                    a = (xx - x0 - inward * rng.uniform(0, 0.3)) * inward
                    b = yy - y0 - k * rng.uniform(0.16, 0.34) - a * lean
                    # Pressed hard at the corner, fading out along the flat.
                    fade = step(a, 0, 0.12) * (1 - step(a, long * 0.35, long))
                    h -= deep * fade * np.maximum(1 - (b / w) ** 2, 0)
                    bare = np.maximum(bare, fade * np.exp(-((b / w) ** 2) * 1.4) * rng.uniform(0.5, 1.0))
    bare *= np.clip(0.72 + 0.3 * fbm(1024, rng, 30, 260, 0.7)[:height], 0, 1)
    du, dv = slopes(ndimage.gaussian_filter(h, 0.8, mode="wrap"), px)
    save("bolt-wrench", du, dv, bare)


# The paint film runs along s, in mm from the head's axis outwards plus from the head's top downwards, which is one
# unbroken line over head, washer and plate. The picture spans 8 mm across the stroke and s from 8 to 42.
SEAL = dict(across=8.0, start=8.0, length=34.0, side=2.1)


def seal():
    """Torque seal: one stroke of a paint pen, as the share of the steel that the film hides."""
    width, height, rng = 256, 1088, np.random.default_rng(6)
    u = (np.arange(width) + 0.5) / width * SEAL["across"] - SEAL["across"] / 2
    s = SEAL["start"] + (np.arange(height) + 0.5) / height * SEAL["length"]
    u, s = np.meshgrid(u, s)
    side = u + SEAL["side"]

    def wander(cells, size, across=False):
        """Smooth noise along the stroke, or along its width."""
        knots, n = np.linspace(0, 1, cells), width if across else height
        k = ndimage.gaussian_filter1d(np.interp(np.linspace(0, 1, n), knots, rng.normal(0, size, cells)), n / cells / 3)
        return k[None, :] if across else k[:, None]

    k = (s - SEAL["start"]) / SEAL["length"]
    centre = 0.5 - 1.0 * k + 0.35 * np.sin(k * 4.4 + 0.6) + wander(9, 0.06)
    left, right = (1.72 * (1 + wander(7, 0.20) + wander(26, 0.028)) + wander(150, 0.022) for _ in range(2))
    off = u - centre
    inside = np.where(off < 0, left, right) - np.abs(off)
    # The pen lands round and leaves dry: its last millimetres are streaks of single fibres.
    first = 10.7 + 0.9 * off ** 2 / 1.7 + wander(14, 0.10, True)
    inside = np.minimum(inside, (s - first) * 0.8)
    soft = 0.10 + 0.05 * np.clip(fbm(1088, rng, 8, 60, 1.0)[:, :width], -1, 1)
    body = step(inside, -soft, soft + 0.10)
    fibres = ndimage.gaussian_filter(rng.normal(0, 1, (height, width)), (60, 1.7))
    fibres /= fibres.std()
    last = 39.4 + wander(12, 0.55, True) + fibres * 0.5
    body *= 1 - step(s, last - 2.6, last)
    film = 0.94 + 0.04 * fibres - 0.32 * step(s, 34.5, 39.0) - 0.20 * (1 - step(s, 10.8, 13.0))
    film += 0.045 * np.clip(fbm(1088, rng, 4, 40, 1.2)[:, :width], -2, 2)
    # Paint draws back from every edge it runs over; how far differs from hair to hair.
    top, outer = np.sqrt(14.25 ** 2 - side ** 2), np.sqrt(18.5 ** 2 - side ** 2)
    slant = (np.hypot(15.0, side) - 14.25) * np.tan(np.radians(30))
    for at, reach, loss in ((top, 0.22, 0.34), (15.0 + slant, 0.20, 0.42), (outer + 12.6, 0.30, 0.45)):
        film -= loss * (1 + 0.45 * wander(20, 1.0, True)) * np.exp(-(((s - at) / reach) ** 2))
    # It never bridges a gap: bare where the head bears on the washer and where the washer lies on the plate.
    for at, before, after in ((np.full_like(s, 27.5), 0.20, 0.30), (outer + 15.5, 0.34, 0.26)):
        ragged = 1 + 0.5 * np.clip(wander(24, 1.0, True), -1.4, 1.8)
        gap = np.where(s < at, (at - s) / before, (s - at) / after) / ragged
        body *= step(gap, 0.75, 1.5)
    cover = np.clip(body * np.clip(film, 0, 1), 0, 1)
    Image.fromarray((np.repeat(cover[..., None], 3, -1) * 255 + 0.5).astype(np.uint8)).save(os.path.join(out, "bolt-seal.png"))
    print("bolt-seal", cover.shape, "covered", cover.mean().round(3))


def finish():
    """32 mm tile. Hot-dip zinc: red is the tone of each dull crystal, green its polish, blue the grey bloom of age."""
    size, rng = 1024, np.random.default_rng(88)
    seeds = rng.random((210, 2)) * size
    warp = [fbm(size, rng, 3, 24, 1.3) * 9 for _ in range(2)]
    yy, xx = np.mgrid[0:size, 0:size]
    best = np.full((size, size), 1e9)
    second = best.copy()
    owner = np.zeros((size, size), int)
    for i, (sx, sy) in enumerate(seeds):
        dx = np.abs(xx + warp[0] - sx) % size
        dy = np.abs(yy + warp[1] - sy) % size
        d = np.hypot(np.minimum(dx, size - dx), np.minimum(dy, size - dy))
        closer = d < best
        second = np.where(closer, best, np.minimum(second, d))
        owner = np.where(closer, i, owner)
        best = np.where(closer, d, best)
    edge = 1 - step(second - best, 0, 9)
    tone = rng.random(len(seeds))[owner]
    feather = fbm(size, rng, 10, 90, 0.9, (1.0, 2.6)) * 0.10
    red = 0.5 + (tone - 0.5) * 0.62 + feather - edge * 0.12 + 0.07 * fbm(size, rng, 60, 400, 0.4)
    green = 0.5 + (rng.random(len(seeds))[owner] - 0.5) * 0.55 + 0.13 * fbm(size, rng, 4, 60, 1.0)
    blue = step(fbm(size, rng, 2, 40, 1.25), 0.35, 1.9) * (0.75 + 0.25 * fbm(size, rng, 40, 200, 0.5))
    rgb = np.clip(np.stack([red, green, blue], -1), 0, 1)
    Image.fromarray((rgb * 255 + 0.5).astype(np.uint8)).save(os.path.join(out, "bolt-finish.png"))
    print("bolt-finish", rgb.reshape(-1, 3).mean(0).round(3))


def paint():
    """24 mm tile. Micaceous iron paint: orange peel, flakes lying nearly flat; blue is the glint of each flake."""
    size, tile, rng = 1024, 24.0, np.random.default_rng(7)
    peel = 0.011 * fbm(size, rng, 6, 34, 1.0) + 0.0022 * fbm(size, rng, 40, 300, 0.8)
    du, dv = slopes(peel, tile / size)
    flake = np.zeros((size, size))
    tilt = np.zeros((2, size, size))
    yy, xx = np.mgrid[-4:5, -4:5]
    for _ in range(9000):
        x, y, a, r = rng.integers(0, size), rng.integers(0, size), rng.uniform(0, np.pi), rng.uniform(1.0, 3.1)
        u, v = xx * np.cos(a) + yy * np.sin(a), (yy * np.cos(a) - xx * np.sin(a)) * 1.7
        inside = np.maximum(abs(u), abs(v) + 0.45 * abs(u)) < r
        iy, ix = (y + yy[inside]) % size, (x + xx[inside]) % size
        flake[iy, ix] = rng.uniform(0.2, 1.0)
        tilt[0][iy, ix], tilt[1][iy, ix] = rng.normal(0, 0.09), rng.normal(0, 0.09)
    save("bolt-paint", du + tilt[0], dv + tilt[1], flake)


HALF = 15.0  # The relief covers 30 x 30 mm of the head's top face, in the bolt's own X and Y.


def capsule(p, a, b):
    a, b = np.asarray(a, float), np.asarray(b, float)
    ab = b - a
    t = np.clip(((p - a) @ ab) / (ab @ ab), 0, 1)
    return np.linalg.norm(p - a - t[..., None] * ab, axis=-1)


def oval(p, centre, rx, ry):
    q = (p - np.asarray(centre)) / (rx, ry)
    r = np.linalg.norm(q, axis=-1)
    return np.abs(r - 1) * r / np.maximum(np.hypot(q[..., 0] / rx, q[..., 1] / ry), 1e-6)


def marks(size):
    """Distance in mm to the centre line of the raised marks: the grade, and a plain triangle as maker's mark."""
    axis = (np.arange(size) + 0.5) / size * 2 * HALF - HALF
    x, y = np.meshgrid(axis, axis)
    turn = np.radians(-38 + 9)
    right, up = np.array([np.cos(turn), np.sin(turn)]), np.array([-np.sin(turn), np.cos(turn)])
    local = np.stack([x, y], -1)
    p = np.stack([local @ right, local @ up], -1)
    d = np.full((size, size), 1e9)
    for cx in (-3.55, 3.55):
        d = np.minimum(d, oval(p, (cx, 5.35), 1.42, 1.38))
        d = np.minimum(d, oval(p, (cx, 2.2), 1.75, 1.72))
    d = np.minimum(d, np.linalg.norm(p - np.array([0.0, 0.75]), axis=-1) - 0.12)
    tri = [np.array([np.sin(a), np.cos(a)]) * 3.1 + (0.0, -6.0) for a in np.radians([0, 120, 240])]
    for i in range(3):
        d = np.minimum(d, capsule(p, tri[i], tri[(i + 1) % 3]))
    return d


def relief_height(size):
    """Forged marks: 0.3 mm proud, flat on top, steep sides with a soft edge, a little starved where the die did not fill."""
    rng = np.random.default_rng(4)
    d = marks(size) + 0.018 * fbm(size, rng, 3, 60, 1.0)
    h = 0.30 * (1 - np.clip((d - 0.46) / 0.20, 0, 1)) * (1 + 0.03 * fbm(size, rng, 2, 14, 1.0))
    return ndimage.gaussian_filter(h, size / 1024 * 1.3)


def relief():
    size = 1024
    h = relief_height(size)
    dish = 0.02 * fbm(size, np.random.default_rng(9), 1, 7, 1.4)
    du, dv = slopes(h + dish, 2 * HALF / size)
    around = ndimage.gaussian_filter(h, 22) - h
    save("bolt-relief", du * 0.4, dv * 0.4, np.clip(1 - np.maximum(around, 0) * 8.0, 0, 1))
    np.save(os.path.join(out, "relief.npy"), relief_height(512).astype(np.float32))


if __name__ == "__main__":
    wanted = sys.argv[2].split(",") if len(sys.argv) > 2 else ["micro", "grain", "wrench", "seal", "finish", "paint", "relief"]
    for name in wanted:
        globals()[name]()
