# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""What the city model leaves off its roofs: overhanging eaves with a fascia, chimneys, and the plant on flat roofs."""
import numpy as np
from scipy.spatial import cKDTree

EAVES, FASCIA = 0.55, 0.24
TILE, SLATE, GRAVEL, SEDUM = (0.168, 0.078, 0.051), (0.068, 0.070, 0.076), (0.245, 0.235, 0.215), (0.120, 0.135, 0.062)
RED = (0.98, 1.30)  # red over green in the photograph: slate below, fresh tiles above
TIMBER = (0.086, 0.077, 0.066)  # what stands in the lake: bathing piers, boat houses
RENDER, METAL = (0.34, 0.315, 0.28), (0.20, 0.20, 0.195)


def colours(roofs, centre, seen, wet=None):
    """One clean colour per roof, linear: what the aircraft saw, pulled to the material it most likely is.

    `seen(x, y)` gives the photograph's linear colour at places, `wet(x, y)` says where the lake is. Pitched and flat
    parts of a house count apart.
    """
    rng = np.random.default_rng(41)
    normal, area = _normals(roofs)
    _, house = np.unique(np.round(centre, 1), axis=0, return_inverse=True)
    part = house.ravel() * 2 + (normal[:, 2] > 0.97)
    u = rng.dirichlet((1, 1, 1), (len(roofs), 24))
    at = np.einsum("nkc,ncd->nkd", u, roofs)
    sample = seen(at[..., 0], at[..., 1])
    out = np.zeros((len(roofs), 3), "f4")
    afloat = wet(centre[:, 0], centre[:, 1]) if wet else np.zeros(len(roofs), bool)
    for rows in np.split(np.argsort(part, kind="stable"), np.flatnonzero(np.diff(np.sort(part))) + 1):
        weight = np.maximum(1, np.minimum(24, (area[rows] * 2).astype(int)))
        all_ = np.concatenate([sample[r, :n] for r, n in zip(rows, weight)])
        light = all_.sum(1)
        r, g, b = np.median(all_[light >= np.percentile(light, 45)], axis=0)  # the sunlit half
        flat = part[rows[0]] % 2
        if afloat[rows].mean() > 0.5:
            out[rows] = np.array(TIMBER) * rng.uniform(0.9, 1.1)
            continue
        if flat:
            kind = SEDUM if g > r * 1.06 and g > b * 1.15 else GRAVEL
        else:
            # Old tiles weather from red over brown to nearly slate: how red the photograph is decides how far.
            red = np.clip((r / max(g, 1e-3) - RED[0]) / (RED[1] - RED[0]), 0, 1)
            kind = tuple(np.array(SLATE) * (1 - red) + np.array(TILE) * red)
        kind = np.array(kind) * rng.uniform(0.78, 1.22) * (1 + rng.normal(0, 0.04, 3))
        own = np.array([r, g, b]) * 0.75
        own *= np.clip(kind.sum() / max(own.sum(), 1e-3), 0.6, 1.5)
        out[rows] = 0.7 * kind + 0.3 * own
    return out


def _box(centre, turn, size, low, high):
    """Five sides of an upright box as ten triangles. centre, turn, size: arrays over boxes."""
    c, s = np.cos(turn), np.sin(turn)
    corner = np.array([(-1, -1), (1, -1), (1, 1), (-1, 1)]) / 2
    x = centre[:, None, 0] + corner[None, :, 0] * size[:, None, 0] * c[:, None] - corner[None, :, 1] * size[:, None, 1] * s[:, None]
    y = centre[:, None, 1] + corner[None, :, 0] * size[:, None, 0] * s[:, None] + corner[None, :, 1] * size[:, None, 1] * c[:, None]
    foot = np.stack([x, y, np.broadcast_to(low[:, None], x.shape)], -1)
    top = np.stack([x, y, np.broadcast_to(high[:, None], x.shape)], -1)
    faces = [np.stack([top[:, 0], top[:, 1], top[:, 2]], 1), np.stack([top[:, 0], top[:, 2], top[:, 3]], 1)]
    for k in range(4):
        n = (k + 1) % 4
        faces += [np.stack([foot[:, k], foot[:, n], top[:, n]], 1), np.stack([foot[:, k], top[:, n], top[:, k]], 1)]
    return np.concatenate(faces)


def _normals(tri):
    n = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
    size = np.linalg.norm(n, axis=1)
    n = n / np.maximum(size, 1e-9)[:, None]
    return np.where(n[:, 2:] < 0, -n, n), size / 2


def eaves(roofs, walls, colour, soffit=False):
    """Triangles and their colours. A strip along every free edge of a roof: outwards by half a metre where the model ends flush with the wall, then down."""
    key = np.round(roofs * 100).astype(np.int64)
    one = key[..., 0] * 4_000_037 * 2_000_003 + key[..., 1] * 2_000_003 + key[..., 2]
    a, b = one.ravel(), np.roll(one, -1, 1).ravel()
    pair = np.stack([np.minimum(a, b), np.maximum(a, b)], 1)
    _, first, uses = np.unique(pair, axis=0, return_index=True, return_counts=True)
    free = first[uses == 1]
    t, k = free // 3, free % 3
    p, q, other = roofs[t, k], roofs[t, (k + 1) % 3], roofs[t, (k + 2) % 3]
    run = q - p
    long = np.linalg.norm(run, axis=1)
    out = np.stack([run[:, 1], -run[:, 0]], 1) / np.maximum(np.linalg.norm(run[:, :2], axis=1), 1e-6)[:, None]
    out *= np.where(((other[:, :2] - p[:, :2]) * out).sum(1) > 0, -1, 1)[:, None]
    normal, _ = _normals(roofs)
    normal = normal[t]
    keep = (long > 0.8) & (normal[:, 2] > 0.25) & (np.linalg.norm(run[:, :2], axis=1) > 0.6)
    p, q, out, normal, colour = p[keep], q[keep], out[keep], normal[keep], colour[t][keep]
    # Is there a wall right below, or does the roof already stand over?
    rng = np.random.default_rng(0)
    s = rng.random((len(walls), 30, 2))
    s = np.where(s.sum(-1, keepdims=True) > 1, 1 - s, s)
    on = walls[:, None, 0] + s[..., :1] * (walls[:, None, 1] - walls[:, None, 0]) + s[..., 1:] * (walls[:, None, 2] - walls[:, None, 0])
    gap, _ = cKDTree(on[..., :2].reshape(-1, 2)).query((p + q)[:, :2] / 2)
    reach = np.where(gap < 0.25, EAVES, 0.04)
    fall = np.clip(-(normal[:, :2] * out).sum(1) / normal[:, 2], -1.2, 0.3)
    step = np.concatenate([out, fall[:, None]], 1) * reach[:, None]
    down = np.array([0, 0, -FASCIA])
    strips = [(p, q, q + step, p + step), (p + step, q + step, q + step + down, p + step + down)]
    if soffit:
        strips.append((p + step + down, q + step + down, q + down, p + down))
    dark = 0.45 * colour + 0.25 * np.array(METAL)
    shapes = np.concatenate([np.stack(c, 1) for a, b, c_, d in strips for c in ((a, b, c_), (a, c_, d))])
    return shapes, np.concatenate([colour, colour, *([dark] * (2 * len(strips) - 2))]).astype("f4")


def tops(roofs, centre):
    """Triangles and colours of chimneys near the ridges, lift heads and vents on the flat roofs. Steady rolls, so every run gives the same town."""
    rng = np.random.default_rng(77)
    normal, area = _normals(roofs)
    _, house = np.unique(np.round(centre, 1), axis=0, return_inverse=True)
    house = house.ravel()
    out = []
    order = np.argsort(house, kind="stable")
    for rows in np.split(order, np.flatnonzero(np.diff(house[order])) + 1):
        tri, n, a = roofs[rows], normal[rows], area[rows]
        pitched = (n[:, 2] > 0.55) & (n[:, 2] < 0.97) & (a > 6)
        flat = (n[:, 2] > 0.985) & (a > 12)
        if a[pitched].sum() > 45:
            count = min(5, 1 + int(a[pitched].sum() // 130))
            pick = rng.choice(np.flatnonzero(pitched), count, p=a[pitched] / a[pitched].sum())
            for t in pick:
                peak = tri[t][np.argmax(tri[t][:, 2])]
                spot = tri[t].mean(0) * 0.45 + peak * 0.55
                turn = np.arctan2(n[t, 1], n[t, 0])
                high = min(peak[2] + 0.7, spot[2] + 2.4)
                wide, deep = rng.uniform(0.55, 0.8), rng.uniform(0.7, 1.5)
                out.append((spot[0], spot[1], turn, wide, deep, spot[2] - 1.0, high))
                out.append((spot[0], spot[1], turn, wide + 0.22, deep + 0.22, high, high + 0.13))
        if a[flat].sum() > 90:
            flats = np.flatnonzero(flat)
            big = flats[np.argmax(a[flats])]
            edge = tri[big][1] - tri[big][0]
            turn = np.arctan2(edge[1], edge[0])
            spot = tri[big].mean(0)
            if a[flat].sum() > 200:
                out.append((spot[0], spot[1], turn, rng.uniform(2.6, 4.2), rng.uniform(2.2, 3.0), spot[2] - 0.2, spot[2] + rng.uniform(1.5, 2.3)))
            for t in rng.choice(flats, min(7, 1 + int(a[flat].sum() // 110)), p=a[flats] / a[flats].sum()):
                u = rng.dirichlet((2, 2, 2))
                spot = (tri[t] * u[:, None]).sum(0)
                size = rng.uniform(0.6, 1.5, 2)
                out.append((spot[0], spot[1], turn, size[0], size[1], spot[2] - 0.1, spot[2] + rng.uniform(0.4, 0.95)))
    r = np.array(out)
    tone = np.where((r[:, 6] - r[:, 5] > 1.2)[:, None], RENDER, METAL) * rng.uniform(0.7, 1.15, (len(r), 1))
    return _box(r[:, :2], r[:, 2], r[:, 3:5], r[:, 5], r[:, 6]), np.tile(tone, (10, 1)).astype("f4")


def dressed(roofs, walls, centre, seen, wet=None, soffit=False, seen_from=None):
    """Roofs with everything on them: triangles and one linear colour each. Eaves and chimneys only where `seen_from(x, y)` says so."""
    colour = colours(roofs, centre, seen, wet)
    close = seen_from(*centre.T) if seen_from else np.ones(len(roofs), bool)
    parts = [(roofs, colour), eaves(roofs[close], walls, colour[close], soffit), tops(roofs[close], centre[close])]
    return np.concatenate([p for p, _ in parts]), np.concatenate([c for _, c in parts])
