# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""Clipped hedges as closed bodies. Two crossed cards do for a tuft of grass; a row of them seen from above is a zigzag
of folded paper. `solid` puts a body in their place, with the leaves of their picture and the light baked on them."""
import numpy as np

# Half a cross-section from the foot of one side to the middle of the top: out, up (metres of a hedge 1.7 m high).
PROFILE = np.array([(0.39, 0.0), (0.37, 0.85), (0.35, 1.56), (0.26, 1.67), (0.0, 1.69)])
# Light on each of those points over the light of the cards, which stand upright inside.
SUNNY = np.array([0.52, 0.8, 0.95, 1.25, 1.35])
SHADED = np.array([0.45, 0.68, 0.85, 1.2, 1.35])
# The part of a picture that is all leaves; to the right of it is the end of the piece, above it single shoots.
LEAVES = (0.04, 0.76, 0.0, 0.88)
PICTURE = 1.85  # metres a picture is high
STEP = 1.2


def _along(quads, run):
    """How far along the run each card stands, and which cards belong to it."""
    x0, y0, x1, y1 = run
    length = float(np.hypot(x1 - x0, y1 - y0))
    way = np.array([(x1 - x0) / length, (y1 - y0) / length])
    foot = quads[:, :2, :2].mean(1) - (x0, y0)
    t, off = foot @ way, foot @ np.array([-way[1], way[0]])
    tall = np.ptp(quads[..., 2], axis=1) > 1.5
    return t, tall & (np.abs(off) < 0.2) & (t > -0.2) & (t < length + 0.2), length, way


def _body(run, t, uv, light, length, way, grid, rng):
    count = max(1, round(length / STEP))
    stops = np.linspace(0, length, count + 1)
    order = np.argsort(t)
    # A little uneven, as shears leave it, and the light without steps from one piece to the next.
    lit = np.stack([[np.average(light[:, c], weights=np.exp(-((t - s) / 1.4) ** 2) + 1e-9) for c in range(3)] for s in stops])
    side = np.array([-way[1], way[0]])
    # The side that looks south has the sun.
    gains = (SUNNY, SHADED) if side[1] < 0 else (SHADED, SUNNY)
    reach = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(PROFILE, axis=0).T))]) / PICTURE
    high = LEAVES[3] - np.abs(LEAVES[3] - reach)
    points = np.empty((2, count + 1, len(PROFILE), 3))
    for hand, sign in enumerate((1, -1)):
        for i, s in enumerate(stops):
            wave = rng.normal(0, 0.012, (len(PROFILE), 2)) * (PROFILE[:, 1:] > 0)
            wave[-1] = 0
            out = PROFILE + wave
            points[hand, i, :, :2] = np.array(run[:2]) + way * s + side * sign * out[:, :1]
            points[hand, i, :, 2] = out[:, 1]
    quads, uvs, lights = [], [], []

    def add(corners, at, glow):
        quads.append(corners), uvs.append(at), lights.append(glow)

    for i in range(count):
        tile = np.floor(uv[order[min(len(order) - 1, i * len(order) // count)]].mean(0) * grid) / grid
        # Every second piece the other way round, so that the leaves go on across the joint.
        ends = (LEAVES[0], LEAVES[1]) if i % 2 else (LEAVES[1], LEAVES[0])
        for hand in (0, 1):
            for k in range(len(PROFILE) - 1):
                ring = [(i, k), (i + 1, k), (i + 1, k + 1), (i, k + 1)]
                if hand == 0:  # Outwards on both sides.
                    ring = ring[::-1]
                add([points[hand, a, b] for a, b in ring], [tile + (np.array([ends[a - i], high[b]]) / grid) for a, b in ring],
                    [lit[a] * gains[hand][b] for a, b in ring])
    for i, outward in ((0, -1), (count, 1)):
        tile = np.floor(uv[order[0]].mean(0) * grid) / grid
        for k in range(len(PROFILE) - 1):
            ring = [(0, k), (1, k), (1, k + 1), (0, k + 1)]
            if outward > 0:
                ring = ring[::-1]
            across = [0.4 + (1 if hand else -1) * PROFILE[b][0] / PICTURE for hand, b in ring]
            add([points[hand, i, b] for hand, b in ring], [tile + np.array([u, reach[b] if b < 3 else high[b]]) / grid for u, (_, b) in zip(across, ring)],
                [lit[i] * SHADED[b] for _, b in ring])
    return np.array(quads), np.array(uvs), np.array(lights)


def solid(quads, uvs, light, runs, grid, seed=3):
    """Cards as (n, 4, ...) arrays, Z up; `runs` as in building_site.HEDGES. Returns them with bodies instead of the hedges' cards."""
    rng = np.random.default_rng(seed)
    rest, made = np.ones(len(quads), bool), []
    for run in runs:
        t, mine, length, way = _along(quads, run)
        if not mine.any():
            raise ValueError(f"no cards along the hedge {run}")
        made.append(_body(run, t[mine], uvs[mine], light[mine].mean(1), length, way, grid, rng))
        rest &= ~mine
    print(f"[hedges] {(~rest).sum()} cards became {sum(len(m[0]) for m in made)} faces")
    return [np.concatenate([old[rest], *(m[i] for m in made)]) for i, old in enumerate((quads, uvs, light))]
