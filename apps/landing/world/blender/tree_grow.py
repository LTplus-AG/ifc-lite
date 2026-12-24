# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""Grows full-size trees as geometry: branches reach for light inside a crown of lobes, twigs carry one sheet per leaf.

`Skeleton` holds branch points with a parent each. `crown()` grows it by space colonisation, `spire()` in whorls.
`sprays()` hangs leaves on every thin shoot. All in metres, Z up, the foot of the trunk at the origin.
"""
import math

import numpy as np
from mathutils.kdtree import KDTree


def unit(v):
    return v / np.maximum(np.linalg.norm(v, axis=-1, keepdims=True), 1e-9)


class Skeleton:
    def __init__(self):
        self.points, self.parent = [], []

    def add(self, point, parent):
        self.points.append(np.asarray(point, float))
        self.parent.append(parent)
        return len(self.points) - 1

    def finish(self, trunk, tip=0.004, power=2.0):
        """Radii by the pipe rule, scaled so that the foot is `trunk` metres thick in radius."""
        self.points, self.parent = np.array(self.points), np.array(self.parent)
        n = len(self.points)
        load, kids, ends = np.zeros(n), np.zeros(n, int), np.zeros(n, int)
        for i in range(n - 1, 0, -1):
            if not kids[i]:
                load[i] += 1
            load[self.parent[i]] += load[i]
            kids[self.parent[i]] += 1
            ends[self.parent[i]] = max(ends[self.parent[i]], ends[i] + 1)
        share = load / load[0]
        self.radius = np.maximum(tip, trunk * share ** (1 / power))
        self.ends = ends  # Steps to the furthest tip.
        return self


def lobes(rng, height, radius, bole, count, flat=0.75):
    """Clumps of foliage on a dome: centres and radii. Real crowns are bundles of these with shade between them."""
    out, middle, half = [], (bole + height) / 2, (height - bole) / 2
    golden = math.pi * (3 - math.sqrt(5))
    for i in range(count):
        up = 1 - 1.72 * (i + 0.5) / count  # The underside is left thinner than the top.
        around = math.sqrt(max(0, 1 - up * up))
        a = i * golden + rng.uniform(-0.35, 0.35)
        size = radius * rng.uniform(0.30, 0.44)
        reach = rng.uniform(0.9, 1.06)
        centre = np.array([math.cos(a) * around * (radius - size) * reach, math.sin(a) * around * (radius - size) * reach, middle + up * (half - size * flat) * reach])
        out.append((centre, size, flat))
    return out


def fill(rng, clumps, count):
    """Points in the outer part of every lobe, more in the large ones."""
    weight = np.array([s ** 2 for _, s, _ in clumps])
    picks = rng.choice(len(clumps), count, p=weight / weight.sum())
    ball = unit(rng.normal(size=(count, 3))) * (rng.uniform(0.25, 1.0, (count, 1)) ** 0.45)
    centre = np.array([c for c, _, _ in clumps])[picks]
    size = np.array([[s, s, s * f] for _, s, f in clumps])[picks]
    return centre + ball * size


def crown(rng, targets, bole, trunk, step=0.3, reach=4.5, kill=0.75, lean=0.25, rounds=160):
    """A bole up to `bole`, then shoots towards the targets that nothing has reached yet."""
    tree, last, p = Skeleton(), -1, np.zeros(3)
    drift = rng.normal(0, 0.05, 2)
    for i in range(max(2, round(bole / step)) + 1):
        last = tree.add(p, last)
        p = p + np.array([drift[0] * step + rng.normal(0, 0.012), drift[1] * step + rng.normal(0, 0.012), step])
    alive, along = np.ones(len(targets), bool), [np.array([0, 0, 1.0])] * len(tree.points)
    nearest, distance = np.full(len(targets), -1), np.full(len(targets), np.inf)
    fresh = list(range(len(tree.points)))[-3:]  # Nothing sprouts from the lower bole.
    for turn in range(rounds):
        index = KDTree(len(fresh))
        for i in fresh:
            index.insert(tree.points[i], i)
        index.balance()
        for t in np.nonzero(alive)[0]:
            _, i, d = index.find(targets[t])
            if d < distance[t]:
                nearest[t], distance[t] = i, d
        alive &= distance > kill
        # Early on every target pulls, or a wide crown would never get off the bole.
        near = alive & (distance < (reach if turn > 25 else 60))
        if not near.any():
            break
        pull = {}
        for t in np.nonzero(near)[0]:
            pull.setdefault(nearest[t], []).append(targets[t])
        fresh = []
        for i, goals in pull.items():
            here = tree.points[i]
            way = unit(unit(np.array(goals) - here).sum(0) + rng.normal(0, 0.18, 3))
            way = unit(way + along[i] * 0.9 + np.array([0, 0, lean * 0.35]))
            new = here + way * step
            fresh.append(tree.add(new, i))
            along.append(way)
        if not fresh:
            break
    return tree.finish(trunk)


def spire(rng, height, radius, bole, trunk, whorl=0.42):
    """A conifer: a straight stem, whorls of limbs that dip and lift their ends, flat side shoots."""
    tree, stem, limbs = Skeleton(), [], []
    count = round(height / 0.2)
    for i in range(count + 1):
        h = height * i / count
        stem.append(tree.add((0.05 * math.sin(h * 0.6), 0.04 * math.sin(h * 0.45 + 1), h), stem[-1] if stem else -1))
    level = bole
    while level < height - 0.35:
        share = (level - bole) / (height - bole)
        length = radius * (1 - share) ** 0.82 * (0.55 + 0.45 * min(1, share * 9)) + 0.12
        turn = rng.uniform(0, 6.28)
        number = rng.integers(5, 8)
        for k in range(number):
            a, long = turn + 6.283 * k / number + rng.normal(0, 0.16), length * rng.uniform(0.72, 1.08)
            limbs.append((level + rng.normal(0, 0.09), a, long, share))
        level += whorl * (1.15 - 0.45 * share) * rng.uniform(0.85, 1.15)
    for z, a, long, share in limbs:
        root = stem[int(np.clip(z / height * count, 0, count))]
        out, side = np.array([math.cos(a), math.sin(a), 0]), np.array([-math.sin(a), math.cos(a), 0])
        steps, last, base = max(2, round(long / 0.22)), root, tree.points[root]
        rise = 0.55 * share - 0.22 + rng.normal(0, 0.05)
        for i in range(1, steps + 1):
            u = i / steps
            p = base + out * long * u + np.array([0, 0, long * (rise * u + 0.24 * u ** 3)]) + side * 0.05 * long * math.sin(u * 3 + a)
            last = tree.add(p, last)
            wide = 0.52 * long * (1 - u) ** 0.8 + 0.14
            for s in (-1, 1):
                if u < 0.14 or rng.random() < 0.1:
                    continue
                twig, w = last, wide * rng.uniform(0.7, 1.1)
                for j in range(1, max(1, round(w / 0.2)) + 1):
                    v = j * 0.2
                    twig = tree.add(p + (side * s * 0.8 + out * 0.6) * v + np.array([0, 0, -0.16 * v * v - 0.03 + rng.normal(0, 0.012)]), twig)
    # Parents must come before their children for the pipe rule; limbs were added after the stem, so they do.
    return tree.finish(trunk, tip=0.004, power=1.8)


def tubes(tree, thinnest=0.0, sides=(10, 7, 5, 3)):
    """Wood as tapering tubes: vertices, quads, and each quad's thickness (radius). Thinner parts than `thinnest` are left out."""
    verts, quads, thick = [], [], []
    main = np.full(len(tree.points), -1)
    for i in range(1, len(tree.points)):
        p = tree.parent[i]
        if main[p] < 0 or tree.radius[i] > tree.radius[main[p]]:
            main[p] = i
    for i in range(1, len(tree.points)):
        p = tree.parent[i]
        if main[p] == i and p > 0:
            continue  # Part of the run its parent belongs to.
        run, k = [p, i], i
        while main[k] >= 0:
            k = main[k]
            run.append(k)
        radii = [min(tree.radius[p], tree.radius[i] * 1.15)] + [tree.radius[k] for k in run[1:]]
        while len(run) > 1 and radii[-1] < thinnest:
            run.pop(), radii.pop()
        if len(run) < 2:
            continue
        pts = tree.points[run]
        n = sides[0] if radii[1] > 0.12 else sides[1] if radii[1] > 0.04 else sides[2] if radii[1] > 0.012 else sides[3]
        ahead = unit(np.gradient(pts, axis=0))
        ref = np.array([1.0, 0, 0]) if abs(ahead[0][0]) < 0.8 else np.array([0, 1.0, 0])
        u = unit(np.cross(ahead, ref))
        v = np.cross(ahead, u)
        base = len(verts)
        for q in range(len(run)):
            flare = 1 + 0.55 * math.exp(-pts[q][2] / 0.35) if run[0] == 0 else 1
            for s in range(n):
                a = 6.2832 * s / n
                verts.append(pts[q] + (u[q] * math.cos(a) + v[q] * math.sin(a)) * radii[q] * flare)
        for q in range(len(run) - 1):
            for s in range(n):
                a, b = base + q * n + s, base + q * n + (s + 1) % n
                quads.append((a, b, b + n, a + n))
                thick.append(radii[q])
    return np.array(verts), np.array(quads), np.array(thick)


def sprays(rng, tree, middle, young, per, length, leaf, count, width=0.7, droop=0.25, bend=0.5):
    """Leaves in two ranks along short shoots at every branch point within `young` steps of a tip. Returns corners (n, 4, 3).

    `per` shoots a point, `length` of a shoot, `leaf` size, `count` leaves on each, `bend` how far they turn to the sky.
    """
    at = np.nonzero(tree.ends <= young)[0]
    at = np.repeat(at, per)
    n = len(at)
    along = unit(tree.points[at] - tree.points[tree.parent[at]])
    out = unit(tree.points[at] - middle)
    way = unit(along * 0.5 + out * 0.5 + rng.normal(0, 0.62, (n, 3)) - [0, 0, droop])
    start = tree.points[at] - along * rng.uniform(0, 0.25, (n, 1))
    long = length * rng.uniform(0.55, 1.25, (n, 1))
    up = unit(np.array([0, 0, 1.0]) * bend + out * 0.5 + rng.normal(0, 0.45, (n, 3)))
    side = unit(np.cross(way, up))
    k = np.tile(np.arange(count), n)
    i = np.repeat(np.arange(n), count)
    u = ((k + rng.uniform(0, 0.8, len(k))) / count)[:, None]
    hand = np.where(k % 2 == 0, 1.0, -1.0)[:, None]
    size = leaf * rng.uniform(0.62, 1.2, (len(k), 1))
    root = start[i] + way[i] * long[i] * u + np.array([0, 0, -droop * 0.4]) * u * u * long[i]
    tip = unit(way[i] * 0.55 + side[i] * hand * 0.85 + rng.normal(0, 0.28, (len(k), 3)) - [0, 0, droop * 0.8])
    face = unit(up[i] + rng.normal(0, 0.42, (len(k), 3)))
    across = unit(np.cross(tip, face)) * size * width / 2
    fold = unit(np.cross(across, tip)) * size * 0.07
    root = root + tip * size * 0.18
    return np.stack([root, root + tip * size * 0.45 + across + fold, root + tip * size, root + tip * size * 0.45 - across + fold], 1)
