# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""Relief for the painted facades of facade.py in stills: surrounds, sills, shutters, balconies, where the paint has them."""
import numpy as np

STONE, SLAB = (0.50, 0.48, 0.43), (0.44, 0.43, 0.41)
GREEN, RAIL, DARK = (0.011, 0.026, 0.014), (0.30, 0.31, 0.31), (0.016, 0.017, 0.018)


def _bars(x0, x1, y0, y1, wide, deep, colour):
    """A frame around an opening, standing out from the wall by `deep`."""
    return [(x0 - wide, x0, y0 - wide, y1 + wide, deep, colour), (x1, x1 + wide, y0 - wide, y1 + wide, deep, colour),
            (x0, x1, y1, y1 + wide, deep, colour)]


# Per sheet of facade.py: boxes on one bay as left, right, low, high (metres), how far they stand out, colour.
CLASSIC = [*_bars(0.95, 2.05, 0.85, 2.45, 0.13, 0.15, STONE), (0.75, 2.25, 0.69, 0.80, 0.24, STONE),
           (0.25, 0.81, 0.85, 2.45, 0.09, GREEN), (2.19, 2.75, 0.85, 2.45, 0.09, GREEN)]
BALCONY = [(0.0, 3.0, -0.06, 0.20, 1.45, SLAB)]
RAILING = [(0.0, 3.0, 0.32, 1.10, 1.40, RAIL)]  # a sheet at the edge of the slab, not a block
WIDE = [*_bars(0.35, 2.65, 0.10, 2.45, 0.07, 0.17, DARK), (0.28, 2.72, 0.02, 0.10, 0.22, SLAB)]
SLIM = [*_bars(0.35, 1.60, 0.10, 2.45, 0.07, 0.17, DARK), (0.28, 1.67, 0.02, 0.10, 0.22, SLAB)]


def cells(walls, bay, kind, eye, reach):
    """One row per bay of every wall that faces the eye: its low left corner, the vectors along and up it, outwards, kind, place on the sheet."""
    d1, d2 = bay[:, 1] - bay[:, 0], bay[:, 2] - bay[:, 0]
    det = d1[:, 0] * d2[:, 1] - d1[:, 1] * d2[:, 0]
    good = np.abs(det) > 1e-3
    walls, bay, kind, d1, d2, det = (a[good] for a in (walls, bay, kind, d1, d2, det))
    e1, e2 = walls[:, 1] - walls[:, 0], walls[:, 2] - walls[:, 0]
    along = (e1 * d2[:, 1:] - e2 * d1[:, 1:]) / det[:, None]
    rise = (e2 * d1[:, :1] - e1 * d2[:, :1]) / det[:, None]
    wide = np.linalg.norm(along, axis=1)
    out = np.cross(along, rise)
    out /= np.maximum(np.linalg.norm(out, axis=1), 1e-6)[:, None]
    look = eye - walls.mean(1)
    away = np.linalg.norm(look, axis=1)
    out = np.where((out * look).sum(1, keepdims=True) < 0, -out, out)
    keep = (wide > 2.0) & (wide < 4.6) & (rise[:, 2] > 2.2) & (rise[:, 2] < 3.8) & (away < reach) & ((out * look).sum(1) / away > 0.04)
    rows = []
    for t in np.flatnonzero(keep):
        low, high = np.floor(bay[t].min(0) + 1e-3).astype(int), np.ceil(bay[t].max(0) - 1e-3).astype(int)
        i, j = (a.ravel() for a in np.meshgrid(np.arange(low[0], high[0]), np.arange(low[1], high[1])))
        q = np.stack([i + 0.5, j + 0.5], 1) - bay[t, 0]
        s = (q[:, 0] * d2[t, 1] - q[:, 1] * d2[t, 0]) / det[t]
        r = (d1[t, 0] * q[:, 1] - d1[t, 1] * q[:, 0]) / det[t]
        inside = (s >= 0) & (r >= 0) & (s + r < 1)
        for a, b in zip(i[inside], j[inside]):
            foot = walls[t, 0] + along[t] * (a - bay[t, 0, 0]) + rise[t] * (b - bay[t, 0, 1])
            rows.append((*foot, *along[t], *rise[t], *out[t], kind[t], a % 4, b % 4))
    return np.array(rows, "f8").reshape(-1, 15)


def boxes(rows, parts, sheet=False):
    """Triangles and colours of the parts on every row. `sheet`: the front only, thin, for railings."""
    foot, along, rise, out = rows[:, 0:3], rows[:, 3:6] / 3.0, rows[:, 6:9] / 2.95, rows[:, 9:12]
    shapes, tones = [], []
    for x0, x1, y0, y1, deep, colour in parts:
        at = lambda x, y, z: foot + along * x + rise * y + out * z
        near = deep - 0.04 if sheet else 0.0
        a, b, c, d = at(x0, y0, deep), at(x1, y0, deep), at(x1, y1, deep), at(x0, y1, deep)
        e, f, g, h = at(x0, y0, near), at(x1, y0, near), at(x1, y1, near), at(x0, y1, near)
        for p, q, r, s in ((a, b, c, d), (e, a, d, h), (b, f, g, c), (d, c, g, h), (e, f, b, a)):
            shapes += [np.stack([p, q, r], 1), np.stack([p, r, s], 1)]
        tones.append(np.tile(np.array(colour, "f4"), (10 * len(rows), 1)))
    return np.concatenate(shapes).astype("f4"), np.concatenate(tones)


def relief(walls, bay, kind, eye, wide_ones, reach=1150.0):
    """Everything that stands out from the walls the eye can see. `wide_ones[row][column]`: which modern bays are wide."""
    rows = cells(walls.astype("f8"), bay.astype("f8"), kind, np.asarray(eye, "f8"), reach)
    which, column, row = rows[:, 12].astype(int), rows[:, 13].astype(int), rows[:, 14].astype(int)
    wide = np.asarray(wide_ones)[row, column]
    sets = [(which == 0, CLASSIC, False), (which == 1, BALCONY, False), (which == 1, RAILING, True), ((which == 2) & wide, WIDE, False), ((which == 2) & ~wide, SLIM, False)]
    made = [boxes(rows[pick], parts, sheet) for pick, parts, sheet in sets if pick.any()]
    return np.concatenate([a for a, _ in made]), np.concatenate([b for _, b in made])
