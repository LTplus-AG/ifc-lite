# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""Turns the orthophoto into ground colour: lifts the shadows of the day it was flown and repaints the parcel."""
import math

import cv2
import numpy as np
from scipy import ndimage

import frame
import plot

# What our garden is made of: linear, as the bake of the building level shows it in the sun.
LAWN, GRAVEL, PAVING, SOIL, GOLD = (0.118, 0.138, 0.062), (0.325, 0.284, 0.216), (0.365, 0.356, 0.344), (0.075, 0.085, 0.035), (0.36, 0.21, 0.035)
FLIGHT_SUN = (128.0, 48.0)  # compass in building axes, elevation; found by `fit_sun`


def cast(surface, step, compass, elevation, reach=110.0):
    """Shadow depth in metres on a height grid (rows north to south) for one sun direction: 0 where lit."""
    size = surface.shape
    dx, dy = math.sin(math.radians(compass)), math.cos(math.radians(compass))
    rise = math.tan(math.radians(elevation))
    top = np.full(size, -1e3, "f4")
    source = surface.astype("f4")
    for k in range(1, int(reach / step)):
        d = k * step
        moved = cv2.warpAffine(source, np.float32([[1, 0, -dx * k], [0, 1, dy * k]]), (size[1], size[0]), borderValue=-1e3)
        top = np.maximum(top, moved - d * rise)
    return np.clip(top - source, 0, None)


def surface_grid(half, step):
    size = int(round(2 * half / step))
    return frame.local_raster("surf", -half, -half, half, half, size, size)


def fit_sun(half=200, step=0.5):
    """Finds the sun of the flight: the direction whose shadows best explain the dark pixels."""
    surface = surface_grid(half, step)
    photo = frame.local_raster("dop", -half, -half, half, half, surface.shape[1], surface.shape[0], cv2.INTER_AREA)
    dark = -np.log(photo.astype("f4").mean(-1) + 4)
    land = surface > frame.LAKE + 0.3
    best = (0, 0, 0)
    for compass in range(90, 271, 6):
        for elevation in range(25, 67, 5):
            shade = cast(surface, step, compass, elevation, 60) > 0.4
            score = float(np.corrcoef(shade[land], dark[land])[0, 1])
            best = max(best, (score, compass, elevation))
    return best


def relight(photo, x0, y1, step, half=520, grid_step=0.5):
    """Divides out the flight's shadows. photo: sRGB uint8; returns linear float."""
    linear = (photo.astype("f4") / 255) ** 2.2
    surface = surface_grid(half, grid_step)
    depth = cast(surface, grid_step, *FLIGHT_SUN)
    relief = frame.local_raster("alti", -half, -half, half, half, *surface.shape[::-1])
    low = ndimage.gaussian_filter((surface - relief < 1.2).astype("f4"), 0.8)
    shade = ndimage.gaussian_filter((depth > 0.35).astype("f4"), 0.8)
    h, w = photo.shape[:2]
    xs, ys = x0 + (np.arange(w) + 0.5) * step, y1 - (np.arange(h) + 0.5) * step
    u, v = np.meshgrid((xs + half) / grid_step - 0.5, (half - ys) / grid_step - 0.5)
    sample = lambda a: cv2.remap(a, u.astype("f4"), v.astype("f4"), cv2.INTER_LINEAR, borderValue=0)
    # The model says where shade may be; the picture says where it is, so leaves and kerbs keep their edges.
    grey = cv2.GaussianBlur(linear.mean(-1), (0, 0), max(0.6, 0.2 / step))
    near = np.clip(cv2.GaussianBlur(sample(shade), (0, 0), 1.0 / step) * 1.7, 0, 1)
    dark = np.clip((0.055 - grey) / 0.035, 0, 1)
    amount = (near * dark * (0.12 + 0.88 * sample(low)))[..., None]
    # Measured lit to shaded ratio: about 11 on grass, 19 on asphalt.
    lifted = linear * (1 + amount * np.array([8.5, 9.6, 5.0], "f4"))
    return lifted, sample(shade)


def _lawn(shape, step, sample):
    """Endless clean lawn: feathered random patches of a clean sample."""
    rng = np.random.default_rng(4)
    out, weight = np.zeros((*shape, 3), "f4"), np.full(shape, 1e-4, "f4")
    size = min(sample.shape[0], sample.shape[1])
    ramp = np.minimum(np.linspace(0, 1, size), np.linspace(1, 0, size)) * 2
    feather = np.minimum.outer(ramp, ramp).astype("f4") + 1e-3
    for r in range(-size // 2, shape[0], size // 2):
        for c in range(-size // 2, shape[1], size // 2):
            i, j = rng.integers(0, sample.shape[0] - size + 1), rng.integers(0, sample.shape[1] - size + 1)
            patch = sample[i:i + size, j:j + size]
            patch = patch[::rng.choice([-1, 1]), ::rng.choice([-1, 1])]
            r0, c0, r1, c1 = max(r, 0), max(c, 0), min(r + size, shape[0]), min(c + size, shape[1])
            if r1 <= r0 or c1 <= c0:
                continue
            f = feather[r0 - r:r1 - r, c0 - c:c1 - c]
            out[r0:r1, c0:c1] += patch[r0 - r:r1 - r, c0 - c:c1 - c] * f[..., None]
            weight[r0:r1, c0:c1] += f
    return out / weight[..., None]


def standing(linear, x0, y1, step, half=520, grid_step=0.5):
    """What stood on the ground when the picture was taken: soft masks of leaves, and of low things such as cars."""
    surface = surface_grid(half, grid_step)
    high = surface - frame.local_raster("alti", -half, -half, half, half, *surface.shape[::-1])
    h, w = linear.shape[:2]
    u = np.broadcast_to((x0 + (np.arange(w, dtype="f4") + 0.5) * step + half) / grid_step - 0.5, (h, w)).astype("f4")
    v = np.broadcast_to(((half - y1 + (np.arange(h, dtype="f4") + 0.5) * step) / grid_step - 0.5)[:, None], (h, w)).astype("f4")
    high = cv2.remap(high.astype("f4"), u, v, cv2.INTER_LINEAR, borderValue=0)
    r, g, b = (cv2.GaussianBlur(linear[..., i], (0, 0), 0.7 / step) for i in range(3))
    green = (g > r * 1.06) & (g > b * 1.12)
    def soft(mask, grow):
        size = 2 * max(1, int(grow / step)) + 1
        return cv2.GaussianBlur(cv2.dilate(mask.astype("f4"), np.ones((size, size), np.uint8)), (0, 0), 0.3 / step)[..., None]
    return soft((high > 0.8) & green, 1.2), soft((high > 0.7) & (high < 3.6) & ~green, 0.6)


def repaint(linear, x0, y1, step):
    """The parcel without the trees we take out: one lawn, a gravel frame, the quay path. Beside it the park, the same way."""
    def box(ax, ay, bx, by):
        return (slice(max(0, int((y1 - by) / step)), int((y1 - ay) / step)), slice(max(0, int((ax - x0) / step)), int((bx - x0) / step)))
    h, w = linear.shape[:2]
    clean = linear[box(5, 1.5, 24, 7.5)]
    if min(clean.shape[:2]) < 12:
        return linear
    odd = (clean[..., 1] < clean[..., 0] * 1.45) | (clean[..., 1] < clean[..., 2] * 1.9)
    odd = cv2.dilate(odd.astype("u1"), np.ones((3, 3), np.uint8), iterations=max(1, int(0.35 / step)))
    clean = np.where(odd[..., None] > 0, np.median(clean[odd == 0], 0) * (1 + 0.08 * np.random.default_rng(1).normal(size=(*odd.shape, 1))), clean).astype("f4")
    lawn = _lawn((h, w), step, clean)
    noise = cv2.resize(np.random.default_rng(2).normal(0, 1, (max(2, int(h * step / 5)), max(2, int(w * step / 5)))).astype("f4"), (w, h), interpolation=cv2.INTER_CUBIC)
    lawn *= (1 + 0.05 * noise)[..., None]
    # Midsummer lawn as the building level has it, greyer than the photograph of a wet May.
    lawn *= np.array(LAWN, "f4") / np.median(lawn, (0, 1))
    grain = np.random.default_rng(3).normal(0, 1, (h, w)).astype("f4")
    gravel = np.array(GRAVEL, "f4") * (1 + 0.025 * noise + 0.05 * grain)[..., None]
    mask = np.zeros((h, w), "f4")
    out = linear.copy()

    def paint(rect, colour, feather=0.35):
        nonlocal out
        mask[:] = 0
        mask[box(*rect)] = 1
        soft = cv2.GaussianBlur(mask, (0, 0), max(0.5, feather / step))[..., None]
        out = out * (1 - soft) + colour * soft
    # Crowns belong to trees, not to the ground: grass where the aircraft saw leaves, paving where it saw a car or a parasol.
    crowns, things = standing(linear, x0, y1, step)
    out = out * (1 - crowns) + lawn * 0.86 * crowns
    out = out * (1 - things) + np.array([0.185, 0.18, 0.17], "f4") * (1 + 0.04 * grain[..., None]) * things
    # The park west of the plot: mown grass, one path down to the lake, gravel under the avenue.
    paint((-83.0, -15.0, 27.0, 14.6), lawn, 0.15)
    paint((-112.0, -15.0, -83.0, 2.6), lawn, 0.15)
    paint((-77.6, -15.0, -73.8, 14.8), gravel * 0.86, 0.12)
    paint((-112.0, -27.5, -66.0, -15.0), gravel, 0.12)
    # Towards our garden its lawn goes on, down to the quay path.
    paint((-66.0, -27.5, -26.0, -15.0), lawn, 0.12)
    # The clay next door bleached by the sun, so it does not outshine the plot.
    here = box(52.0, -30.0, 89.0, 9.0)
    clay = out[here]
    pale = np.clip((clay[..., 0] / np.maximum(clay[..., 1], 1e-3) - 1.25) / 0.25, 0, 1)[..., None] * 0.62
    out[here] = clay * (1 - pale) + np.array([0.46, 0.385, 0.31], "f4") * (clay.mean(-1, keepdims=True) / 0.415) * pale
    # One gravel before the courts, from our garden to the quay.
    mask[:] = 0
    quay = np.array([(30.0, -28.8), (124.0, -28.8), (124.0, -42.2), (90.0, -40.6), (30.0, -39.4)])
    cv2.fillPoly(mask, [np.round((quay - [x0, y1]) * [16 / step, -16 / step]).astype(np.int32)], 1.0, shift=4)
    soft = cv2.GaussianBlur(mask, (0, 0), max(0.5, 0.15 / step))[..., None]
    out = out * (1 - soft) + gravel * soft
    # The garden, zone by zone. The mower leaves stripes.
    y = y1 - (np.arange(h) + 0.5) * step
    mown = lawn * (1 + 0.07 * np.sign(np.sin(y * math.pi / 1.1)))[:, None, None].astype("f4")
    cover = {"gravel": gravel * (1 + 0.07 * noise)[..., None], "grass": mown, "paving": np.array(PAVING, "f4") * (1 + 0.04 * grain)[..., None]}
    for kind, ax, bx, ay, by, _ in plot.GROUND:
        paint((ax, ay, bx, by), cover[kind], 0.06)
    gold = np.random.default_rng(6).random((h, w, 1)) < 0.5
    for boxes, colour in ((plot.BEDS, np.array(SOIL, "f4") * (1 + 0.2 * grain)[..., None]), (plot.FLOWERS, np.where(gold, GOLD, SOIL).astype("f4"))):
        for ax, bx, ay, by in boxes:
            paint((ax, ay, bx, by), colour, 0.05)
    return out


def shoreline(lake):
    """The lake without the piles, rafts and buoys the survey took for ground: only the shore itself is land."""
    dry, _ = ndimage.label(ndimage.binary_erosion(~lake, iterations=3, border_value=1))
    return lake | ~ndimage.binary_dilation(dry == np.bincount(dry[dry > 0]).argmax(), iterations=5)


def kerb(linear, x0, y1, step):
    """A quiet stone edge along the lake instead of the glare of wet concrete in the photograph."""
    half, size = 520, 1041
    h = frame.local_raster("alti", -half, -half, half, half, size, size) - frame.H0
    lake = shoreline(ndimage.binary_opening(h < frame.LAKE - frame.H0 + 0.1))
    dry = ndimage.gaussian_filter(ndimage.distance_transform_edt(~lake) - ndimage.distance_transform_edt(lake), 0.8).astype("f4")
    rows, cols = linear.shape[:2]
    stone = np.array([0.172, 0.163, 0.146], "f4")
    for top in range(0, rows, 512):  # in strips, or a large picture does not fit in memory
        part = linear[top:top + 512]
        x = np.broadcast_to(x0 + (np.arange(cols, dtype="f4") + 0.5) * step, part.shape[:2])
        y = np.broadcast_to((y1 - (top + np.arange(len(part), dtype="f4") + 0.5) * step)[:, None], part.shape[:2])
        away = cv2.remap(dry, x + half, half - y, cv2.INTER_LINEAR, borderValue=99.0)
        noise = cv2.resize(np.random.default_rng(top).normal(0, 1, (len(part) // 4 + 1, cols // 4 + 1)).astype("f4"), (cols, len(part)))
        band = (np.clip((2.9 - away) / 0.5, 0, 1) * np.clip((away + 1.2) / 0.5, 0, 1))[..., None]
        # Behind the kerb only the glare goes, west of the park; the gravel by the plot is ours and stays.
        glare = np.clip((8.0 - away) / 3.0, 0, 1) * (away > 0) * np.clip((part.mean(-1) - 0.20) / 0.12, 0, 1) * (x < -104.0)
        part += (stone * 1.45 - part) * 0.8 * glare[..., None]
        # Open water travels as depth alone: its flecks cost more bytes than the whole shore.
        few = max(1, int(4.0 / step))
        deep = cv2.resize(cv2.resize(part, (cols // few + 1, len(part) // few + 1), interpolation=cv2.INTER_AREA), (cols, len(part)), interpolation=cv2.INTER_CUBIC)
        part += (deep - part) * np.clip((-20.0 - away) / 6.0, 0, 1)[..., None]
        # Our garden has a wall and its own path.
        ax, bx, ay, by = plot.GARDEN
        ours = (x > ax) & (x < bx) & (y > ay - 1) & (y < by)
        part += (stone * (1 + 0.10 * noise[..., None]) - part) * band * ~ours[..., None]
    return linear


def ground(x0, y0, x1, y1, width, height, clean=True):
    """Ground colour, linear, first row at y1. Shadows lifted, parcel repainted."""
    step = (x1 - x0) / width
    photo = frame.local_raster("dop", x0, y0, x1, y1, width, height, cv2.INTER_AREA if step > 0.12 else cv2.INTER_LINEAR)
    linear, _ = relight(photo, x0, y1, step)
    if clean:  # only the plot and what lies round it, or the pictures would not fit in memory
        r0, r1 = (int(np.clip((y1 - y) / step, 0, height)) for y in (108.0, -45.0))
        c0, c1 = (int(np.clip((x - x0) / step, 0, width)) for x in (-108.0, 140.0))
        if r1 > r0 and c1 > c0:
            linear[r0:r1, c0:c1] = repaint(linear[r0:r1, c0:c1], x0 + c0 * step, y1 - r0 * step, step)
        linear = kerb(linear, x0, y1, step)
    return linear


def to_srgb8(linear):
    return np.clip(np.where(linear < 0.0031308, linear * 12.92, 1.055 * np.maximum(linear, 1e-6) ** (1 / 2.4) - 0.055) * 255 + 0.5, 0, 255).astype("u1")
