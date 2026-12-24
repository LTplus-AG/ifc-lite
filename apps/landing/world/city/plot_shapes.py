# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""Our plot as the city level shows it: what `plot.py` lists, in few triangles and with one linear colour each."""
import math
import random

import numpy as np

import boats
import frame
import plot

WET = plot.LAKE + 0.42  # the lake keeps the wall dark and green up to here
STONE, DAMP, COPING = (0.137, 0.131, 0.112), (0.092, 0.087, 0.068), (0.250, 0.240, 0.215)
LEAF = {"hedge": (0.032, 0.049, 0.012), "tree": (0.088, 0.136, 0.034), "straw": (0.30, 0.235, 0.11), "olive": (0.13, 0.13, 0.042),
        "green": (0.080, 0.112, 0.028), "gold": (0.40, 0.235, 0.034)}
BIRCH, BARK = (0.36, 0.335, 0.29), (0.135, 0.12, 0.098)
# Half a cross-section of a clipped hedge: out, up. As PROFILE in blender/hedges.py, with fewer steps.
PROFILE = ((0.39, 0.0), (0.35, 0.92), (0.26, 0.98), (0.0, 1.0))
# Trees this near to the house and this high stand on a stem: the visitor comes close enough to see under them. As STEMS
# in src/world/levels/city/trees.ts.
NEAR, TALL = 75.0, 6.0


class Sheet:
    """Triangles with a colour each."""

    def __init__(self):
        self.shapes, self.tones = [], []

    def quad(self, a, b, c, d, tone):
        self.shapes += [(a, b, c), (a, c, d)]
        self.tones += [tone, tone]

    def arrays(self):
        return np.array(self.shapes, "f4"), np.array(self.tones, "f4")


def _wall(sheet, size, middle, rng):
    """Blocks in courses on the four sides, darker where the lake wets them, and the coping on top."""
    (w, d, h), (mx, my, mz) = size, middle
    top, low = mz + h / 2, plot.LAKE - 0.15
    courses = [low, WET, *np.linspace(WET, top, 4)[1:]]
    corners = [(mx - w / 2, my - d / 2), (mx + w / 2, my - d / 2), (mx + w / 2, my + d / 2), (mx - w / 2, my + d / 2)]
    for (ax, ay), (bx, by) in zip(corners, corners[1:] + corners[:1]):
        long = math.hypot(bx - ax, by - ay)
        # What faces the garden is under ground.
        if long < 1 or ay == by and ay > my or ax == bx and abs(ax - 13.5) < abs(mx - 13.5):
            continue
        for row, (z0, z1) in enumerate(zip(courses, courses[1:])):
            count = 6 if row == 0 else round(long / 1.9)
            for k in range(count):
                s, t = (max(0.0, min(1.0, (k + i + 0.5 * (row % 2)) / count)) for i in (0, 1))
                if row % 2 and k == 0:
                    s = 0.0
                p, q = (ax + (bx - ax) * s, ay + (by - ay) * s), (ax + (bx - ax) * t, ay + (by - ay) * t)
                tone = np.array(DAMP if row == 0 else STONE) * rng.uniform(0.80, 1.18)
                sheet.quad((*p, z0), (*q, z0), (*q, z1), (*p, z1), tone)
    w, d = (s + 0.1 if s < 1 else s for s in (w, d))
    x0, x1, y0, y1, z0, z1 = mx - w / 2, mx + w / 2, my - d / 2, my + d / 2, -0.19, 0.03
    sheet.quad((x0, y0, z1), (x1, y0, z1), (x1, y1, z1), (x0, y1, z1), COPING)
    ring = [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]
    for p, q in zip(ring, ring[1:] + ring[:1]):
        sheet.quad((*p, z0), (*q, z0), (*q, z1), (*p, z1), COPING)


def _hedge(sheet, run, rng):
    x0, y0, x1, y1 = run
    long = math.hypot(x1 - x0, y1 - y0)
    way = np.array([(x1 - x0) / long, (y1 - y0) / long])
    side, count = np.array([-way[1], way[0]]), max(1, round(long / 3.0))
    outline = [(out, up) for out, up in PROFILE] + [(-out, up) for out, up in PROFILE[-2::-1]]
    rings = []
    for i in range(count + 1):
        foot = np.array([x0, y0]) + way * long * i / count
        rings.append([(*(foot + side * (out + rng.uniform(-0.02, 0.02))), up * plot.HEDGE - 0.02) for out, up in outline])
    for a, b in zip(rings, rings[1:]):
        for k in range(len(outline) - 1):
            sheet.quad(a[k], b[k], b[k + 1], a[k + 1], np.array(LEAF["hedge"]) * rng.uniform(0.85, 1.18))
    for ring in (rings[0], rings[-1]):
        for k in range(len(PROFILE) - 1):
            sheet.quad(ring[k], ring[-1 - k], ring[-2 - k], ring[k + 1], LEAF["hedge"])


def _boat(sheet, row):
    x, y, length, beam, heading, hull, stripe, cover = row
    points, faces, first = boats.boat(length, beam, 0.30, 9)
    p = np.array(points)
    # Upright sides: a flare looks away from the sky, and in one tone it would be all shade.
    for k, edge in ((1, 0), (5, 6)):
        p[k::12, 1] = p[edge::12, 1]
        p[k::12, 2] = 0.13  # the boot stripe ends here
    turn = math.radians(heading)
    c, s = math.cos(turn), math.sin(turn)
    p = p @ np.array([[c, s, 0], [-s, c, 0], [0, 0, 1]]) + [x, y, plot.LAKE]
    for n, face in enumerate(faces):
        strip = (n - 1) % 6
        tone = cover if n >= first else hull if n == 0 or strip in (0, 5) else stripe
        for m in range(1, len(face) - 1):
            sheet.shapes.append(p[[face[0], face[m], face[m + 1]]])
            sheet.tones.append(tone)


def _stems(sheet, trees):
    """Three sides each. A surveyed tree has one, ours a few that part from the root on."""
    ours = {(x, y): stems for x, y, _, _, stems in plot.TREES}
    for x, y, z, height, radius, *_ in trees:
        if height < TALL or math.hypot(x, y) > NEAR:
            continue
        count = ours.get((x, y), 1)
        thick, tone = (0.085, BIRCH) if count > 1 else (0.10 + 0.011 * height, BARK)
        for i in range(count):
            lean = np.array([math.cos(i * 2.4), math.sin(i * 2.4)]) * (0.9 if count > 1 else 0.0)
            foot, head = np.array([x, y]) + lean * 0.12, np.array([x, y]) + lean
            ring = [np.array([math.cos(a), math.sin(a)]) * thick for a in (0.3, 0.3 + math.tau / 3, 0.3 + 2 * math.tau / 3)]
            for a, b in zip(ring, ring[1:] + ring[:1]):
                sheet.quad((*(foot + a), z - 0.2), (*(foot + b), z - 0.2), (*(head + b * 0.7), z + height * 0.42), (*(head + a * 0.7), z + height * 0.42), tone)


def everything(trees, hedges=True):
    """Quay, hedges, boats and the stems of the trees round the house. outlook.py grows its hedges leaf by leaf."""
    rng, sheet = random.Random(9), Sheet()
    for size, middle in plot.WALLS:
        _wall(sheet, size, middle, rng)
    for run in plot.HEDGES if hedges else ():
        _hedge(sheet, run, rng)
    for row in plot.BOATS:
        _boat(sheet, row)
    _stems(sheet, trees)
    return sheet.arrays()


def _planted(boxes, kinds, tall, step, rng):
    for x0, x1, y0, y1 in boxes:
        wide, deep = max(1, round((x1 - x0) / step)), max(1, round((y1 - y0) / step))
        for i in range(wide):
            for j in range(deep):
                x, y = x0 + (x1 - x0) * (i + rng.uniform(0.3, 0.7)) / wide, y0 + (y1 - y0) * (j + rng.uniform(0.3, 0.7)) / deep
                yield (x, y, 0.0, rng.uniform(*tall), step * rng.uniform(0.48, 0.62), *LEAF[rng.choice(kinds)])


def trees(surveyed):
    """The surveyed trees without those that give way to the house, and with ours: rows as `survey.trees` gives them."""
    stays = np.array([not plot.in_the_way(x, y, height) for x, y, height in surveyed[:, [0, 1, 3]]])
    rng = random.Random(4)
    heights = frame.local_raster("alti", -102.4, -102.4, 102.4, 102.4, 410, 410) - frame.H0
    rows = [*plot.shrubs(random.Random(3), heights, 102.4)]
    rows += [(x, y, 0.0, height, height * 0.27, *LEAF["tree"]) for x, y, _, height, _ in plot.TREES]
    rows += _planted(plot.BEDS, ("straw", "olive", "olive", "green"), (0.6, 1.1), 1.4, rng)
    rows += _planted(plot.FLOWERS, ("gold", "gold", "green"), (0.35, 0.5), 2.0, rng)
    return np.concatenate([surveyed[stays], np.array(rows)])


def level(h, lake, half):
    """The ground of the plot at the height of its lawn, and deep water right before its wall. A cell is a metre, rows north to south."""
    x, y = np.meshgrid(np.arange(h.shape[1]) - half, half - np.arange(h.shape[0]))
    x0, x1, y0, y1 = plot.GARDEN
    ours = (x >= x0) & (x <= x1) & (y >= y0) & (y <= y1)
    before = (x >= x0 - 1) & (x <= x1 + 1) & (y < y0) & (y > y0 - 6)
    return np.where(ours, -0.03, np.where(before, plot.LAKE - 1.3, h)), lake & ~ours | before, ours
