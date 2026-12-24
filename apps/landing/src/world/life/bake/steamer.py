# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""A saloon paddle steamer like the ones on Lake Lucerne, 63 m long: python steamer.py OUT.bin SUN_X SUN_Y SUN_Z   (numpy)

Model axes: x to the bow, y up, z to starboard, waterline at 0, metres. SUN is the direction to the sun in them, so the
shadows the ship casts on itself hold for one heading. File: uint32 corners, then per corner int16 x, y, z in 1/200 m,
uint8 paint, uint8 sunlight reached and its slope, uint8 sky seen. Four corners make one face.
"""
import math
import sys

import numpy as np

PAINTS = ["white", "boot", "gold", "glass", "teak", "canvas", "funnel", "black", "wood", "steel", "slats"]
faces, paints = [], []


def quad(a, b, c, d, paint):
    faces.append([a, b, c, d])
    paints.append(PAINTS.index(paint))


def box(x0, x1, y0, y1, z0, z1, paint, top=None, bottom=False):
    p = [(x, y, z) for x in (x0, x1) for y in (y0, y1) for z in (z0, z1)]
    for i, (a, b, c, d) in enumerate(((0, 1, 3, 2), (5, 4, 6, 7), (4, 0, 2, 6), (1, 5, 7, 3), (3, 7, 6, 2), (0, 4, 5, 1))):
        if i < 5 or bottom:
            quad(p[a], p[b], p[c], p[d], top if i == 4 and top else paint)


def windows(x0, x1, y0, y1, z, step, fill=0.68, paint="glass"):
    """A row of panes on both long sides of a house."""
    n = max(1, round((x1 - x0) / step))
    w = (x1 - x0) / n
    for i in range(n):
        a, b = x0 + w * (i + 0.5 - fill / 2), x0 + w * (i + 0.5 + fill / 2)
        quad((a, y0, z), (b, y0, z), (b, y1, z), (a, y1, z), paint)
        quad((b, y0, -z), (a, y0, -z), (a, y1, -z), (b, y1, -z), paint)


def rail(points, y, high=1.05, posts=2.2):
    """Two rods and posts; seen from afar they read as a light veil."""
    for (x0, z0), (x1, z1) in zip(points, points[1:]):
        for h, t in ((high, 0.09), (high * 0.5, 0.05)):
            quad((x0, y + h, z0), (x1, y + h, z1), (x1, y + h + t, z1), (x0, y + h + t, z0), "white")
        length = math.hypot(x1 - x0, z1 - z0)
        for k in range(int(length / posts) + 1):
            s = k * posts / length
            x, z = x0 + (x1 - x0) * s, z0 + (z1 - z0) * s
            quad((x - 0.05, y, z), (x + 0.05, y, z), (x + 0.05, y + high, z), (x - 0.05, y + high, z), "white")


def tube(x, z, y0, y1, r0, r1, rake, paint, sides=12, cap=False):
    ring = lambda y, r: [(x - rake * (y - y0) + r * math.cos(a), y, z + r * math.sin(a)) for a in np.linspace(0, 2 * math.pi, sides + 1)]
    low, high = ring(y0, r0), ring(y1, r1)
    for i in range(sides):
        quad(low[i + 1], low[i], high[i], high[i + 1], paint)
        if cap:
            c = (x - rake * (y1 - y0), y1, z)
            quad(high[i + 1], high[i], c, c, paint)


def half_beam(s, y):
    """Half width of the hull at a share of its length (0 stern, 1 bow)."""
    plan = min(1.0, (s / 0.13) ** 0.5) * min(1.0, ((1 - s) / 0.30) ** 0.72 if s < 1 else 0)
    return 3.75 * plan * (0.86 + 0.14 * min(1.0, y / 1.9)) + 0.02


def hull():
    n = 30
    sheer = lambda s: 1.75 + 1.15 * max(0, (s - 0.72) / 0.28) ** 2 + 0.35 * max(0, (0.14 - s) / 0.14) ** 2
    def at(i, side, level):
        s = (i / n) ** 0.9 if i < n else 1.0
        y = {0: 0.0, 1: 0.35, 2: 0.87 * sheer(s), 3: sheer(s)}[level]
        rake = 1.9 * max(0, (s - 0.9) / 0.1) * (y / 2.9) + 0.9 * max(0, (0.06 - s) / 0.06) * -(y / 2.0)
        return (-31 + 61 * s + rake, y, side * half_beam(s, y))
    for i in range(n):
        for side in (1, -1):
            for level, paint in ((0, "boot"), (1, "white"), (2, "white")):
                a, b, c, d = at(i, side, level), at(i + 1, side, level), at(i + 1, side, level + 1), at(i, side, level + 1)
                quad(*((a, b, c, d) if side > 0 else (b, a, d, c)), paint)
            a, b = at(i, side, 2), at(i + 1, side, 2)
            off = 0.03 * side
            quad((a[0], a[1] - 0.1, a[2] + off), (b[0], b[1] - 0.1, b[2] + off), (b[0], b[1], b[2] + off), (a[0], a[1], a[2] + off), "gold")
        a, b, c, d = at(i, 1, 3), at(i + 1, 1, 3), at(i + 1, -1, 3), at(i, -1, 3)
        quad(*[(p[0], p[1] - 0.25, p[2]) for p in (a, b, c, d)], "teak")
    # Row of round lights in the hull, forward and aft of the wheels.
    for x0, x1 in ((-24, -9), (12, 22)):
        k = x0
        while k < x1:
            s = (k + 31) / 61
            z = half_beam(s, 1.0) + 0.03
            quad((k, 0.8, z), (k + 0.4, 0.8, z), (k + 0.4, 1.2, z), (k, 1.2, z), "glass")
            quad((k + 0.4, 0.8, -z), (k, 0.8, -z), (k, 1.2, -z), (k + 0.4, 1.2, -z), "glass")
            k += 1.7


def wheels():
    """Paddle boxes: half drums with a fan of slats, on guards that run out fore and aft."""
    cx, r, inner, outer = 1.5, 3.7, 3.4, 7.2
    steps = 14
    for side in (1, -1):
        arc = [(cx + r * math.cos(a), 1.35 + r * 0.98 * math.sin(a)) for a in np.linspace(0, math.pi, steps + 1)]
        for (x0, y0), (x1, y1) in zip(arc, arc[1:]):
            a, b, c, d = (x0, y0, side * inner), (x1, y1, side * inner), (x1, y1, side * outer), (x0, y0, side * outer)
            quad(*((d, c, b, a) if side > 0 else (a, b, c, d)), "white")
            hub = (cx, 1.35, side * outer)
            quad(hub, d, c, hub, "white")
            # The slats stop short of the rim, which stays a white band with a gold line.
            mid = lambda p, k: (cx + (p[0] - cx) * k, 1.35 + (p[1] - 1.35) * k, side * (outer + 0.04))
            m = tuple(0.5 * (u + v) for u, v in zip(d, c))
            q = tuple(0.8 * u + 0.2 * v for u, v in zip(d, c))
            quad(mid(q, 0.32), mid(q, 0.84), mid(m, 0.84), mid(m, 0.32), "slats")
            quad(mid(d, 0.90), mid(c, 0.90), mid(c, 0.94), mid(d, 0.94), "gold")
        quad((cx - 1, 1.36, side * (outer + 0.06)), (cx + 1, 1.36, side * (outer + 0.06)), (cx + 0.75, 2.25, side * (outer + 0.06)), (cx - 0.75, 2.25, side * (outer + 0.06)), "gold")
        box(cx - r, cx + r, 0.25, 1.35, min(side * inner, side * outer), max(side * inner, side * outer), "white")
        for x0, x1 in ((cx - r, cx - r - 7.5), (cx + r, cx + r + 7.5)):
            a, b, c, d = (x0, 1.5, side * 3.4), (x1, 1.5, side * 3.4), (x1, 1.5, side * 3.75), (x0, 1.5, side * outer)
            quad(a, b, c, d, "teak")
            quad((d[0], 1.1, d[2]), (c[0], 1.1, c[2]), c, d, "white")


def decks():
    # Main deck house, open in front of the wheels.
    box(-25, 19, 1.6, 4.15, -3.15, 3.15, "white")
    windows(-24, -3.2, 2.35, 3.65, 3.19, 1.55)
    windows(6, 18.4, 2.35, 3.65, 3.19, 1.55)
    # Upper deck and its saloon.
    box(-26.5, 20.5, 4.15, 4.4, -4.15, 4.15, "white", top="teak", bottom=True)
    rail([(-26.4, -4.1), (-26.4, 4.1)], 4.4)
    rail([(20.4, -4.1), (20.4, 4.1)], 4.4)
    for z in (-4.1, 4.1):
        rail([(-26.4, z), (20.4, z)], 4.4)
    box(-19, -2.6, 4.4, 6.75, -2.7, 2.7, "wood")
    windows(-18.7, -2.9, 5.15, 6.35, 2.74, 1.35, 0.74)
    box(-25.6, -1.6, 6.75, 6.92, -3.9, 3.9, "canvas", bottom=True)
    # Awning over the fore deck on thin posts.
    box(8.6, 19.6, 6.7, 6.82, -3.9, 3.9, "canvas", bottom=True)
    for x in (-25.2, -22.2, 8.9, 12.3, 15.8, 19.3):
        for z in (-3.75, 3.75):
            box(x - 0.06, x + 0.06, 4.4, 6.7, z - 0.06, z + 0.06, "white")
    # Bridge: wings from side to side and a wheelhouse of varnished wood.
    box(4.6, 7.6, 6.7, 6.9, -6.6, 6.6, "white", top="teak", bottom=True)
    rail([(7.6, -6.6), (7.6, 6.6)], 6.9)
    rail([(4.6, 6.6), (7.6, 6.6)], 6.9)
    rail([(4.6, -6.6), (7.6, -6.6)], 6.9)
    box(5.0, 7.1, 6.9, 9.0, -1.4, 1.4, "wood")
    windows(5.1, 7.0, 7.8, 8.7, 1.44, 0.95, 0.8)
    quad((7.14, 7.8, 1.2), (7.14, 7.8, -1.2), (7.14, 8.7, -1.2), (7.14, 8.7, 1.2), "glass")
    box(4.7, 7.5, 9.0, 9.14, -1.7, 1.7, "white", bottom=True)
    # Funnel with steam pipe, ventilators, masts, boats.
    tube(2.2, 0, 4.4, 11.6, 0.82, 0.78, 0.07, "funnel")
    tube(2.2 - 0.07 * 7.2, 0, 11.6, 13.6, 0.80, 0.80, 0.07, "black", cap=True)
    tube(1.1, 0, 4.4, 12.6, 0.14, 0.14, 0.07, "steel", 6)
    for x, z in ((3.7, 2.1), (3.7, -2.1), (-0.6, 2.0), (-0.6, -2.0)):
        tube(x, z, 4.4, 6.6, 0.28, 0.28, 0, "white", 8)
        tube(x + 0.2, z, 6.5, 7.2, 0.34, 0.5, -0.4, "white", 8, cap=True)
    tube(23.0, 0, 2.2, 15.2, 0.16, 0.08, 0.05, "wood", 6)
    tube(-24.2, 0, 4.4, 13.4, 0.14, 0.07, 0.05, "wood", 6)
    for z in (-3.1, 3.1):
        for i in range(6):
            a, b = -14 + i, -13 + i
            w = lambda x: 0.85 * math.sin(math.pi * min(0.97, max(0.03, (x + 14) / 6))) ** 0.6
            quad((a, 7.0, z), (b, 7.0, z), (b, 7.95, z + w(b)), (a, 7.95, z + w(a)), "white")
            quad((b, 7.0, z), (a, 7.0, z), (a, 7.95, z - w(a)), (b, 7.95, z - w(b)), "white")
            quad((a, 7.95, z + w(a)), (b, 7.95, z + w(b)), (b, 7.95, z - w(b)), (a, 7.95, z - w(a)), "canvas")
    # Benches on the fore deck.
    for x in (10, 12, 14, 16, 18):
        box(x, x + 0.5, 4.4, 4.9, -2.6, 2.6, "teak")
    rail([(20.5, 3.0), (26, 2.0), (29.6, 0.4)], 2.35)
    rail([(20.5, -3.0), (26, -2.0), (29.6, -0.4)], 2.35)


def blocked(origins, directions, triangles):
    """Whether each ray meets a triangle, all pairs, in slices."""
    a, e1, e2 = triangles[:, 0], triangles[:, 1] - triangles[:, 0], triangles[:, 2] - triangles[:, 0]
    out = np.zeros(len(origins), bool)
    for i in range(0, len(origins), 256):
        o, d = origins[i:i + 256, None], directions[i:i + 256, None]
        p = np.cross(d, e2[None])
        det = (e1[None] * p).sum(-1)
        inv = 1 / np.where(np.abs(det) < 1e-9, 1e9, det)
        s = o - a[None]
        u = (s * p).sum(-1) * inv
        q = np.cross(s, e1[None])
        v = (d * q).sum(-1) * inv
        t = (e2[None] * q).sum(-1) * inv
        out[i:i + 256] = ((u >= 0) & (v >= 0) & (u + v <= 1) & (t > 0.02)).any(-1)
    return out


def main():
    hull()
    wheels()
    decks()
    corners = np.array(faces, "f4")
    diagonal = np.cross(corners[:, 2] - corners[:, 0], corners[:, 3] - corners[:, 1])
    flat = np.linalg.norm(diagonal, axis=-1, keepdims=True)
    normals = diagonal / np.maximum(flat, 1e-9)
    triangles = np.concatenate([corners[:, [0, 1, 2]], corners[:, [0, 2, 3]]])
    big = np.linalg.norm(np.cross(triangles[:, 1] - triangles[:, 0], triangles[:, 2] - triangles[:, 0]), axis=-1) > 0.12
    middle = corners.mean(1, keepdims=True)
    # Light is looked up a little inside each corner, on the side the sun or the sky sees.
    spots = (corners * 0.86 + middle * 0.14)
    sun = np.array([float(v) for v in sys.argv[2:5]], "f4")
    sun /= np.linalg.norm(sun)
    solid = triangles[big]
    points = spots.reshape(-1, 3)
    n = np.repeat(normals, 4, axis=0)
    slope = n @ sun
    lit = np.where(slope > 0, slope, 0)
    ask = slope > 0
    lit[ask] *= ~blocked(points[ask] + n[ask] * 0.05, np.repeat(sun[None], ask.sum(), 0), solid)
    seen = np.zeros(len(points), "f4")
    rays = 48
    for k in range(rays):
        z = 1 - (k + 0.5) / rays
        a = k * 2.399963
        d = np.array([math.sqrt(1 - z * z) * math.cos(a), z, math.sqrt(1 - z * z) * math.sin(a)], "f4")
        weight = np.maximum(n @ d, 0)
        ask = weight > 0
        free = np.zeros(len(points))
        free[ask] = ~blocked(points[ask] + n[ask] * 0.05, np.repeat(d[None], ask.sum(), 0), solid)
        seen += weight * free * 2 / rays
    seen += 0.16 * (0.5 - 0.5 * n[:, 1])  # light thrown up by the water
    record = np.zeros(len(points), dtype=[("at", "<i2", 3), ("paint", "u1"), ("sun", "u1"), ("sky", "u1"), ("pad", "u1")])
    record["at"] = np.round(corners.reshape(-1, 3) * 200)
    record["paint"] = np.repeat(paints, 4)
    record["sun"], record["sky"] = np.round(np.clip(lit, 0, 1) * 255), np.round(np.clip(seen, 0, 1) * 255)
    with open(sys.argv[1], "wb") as file:
        file.write(np.uint32(len(points)).tobytes() + record.tobytes())
    print(len(faces), "faces", 4 + record.nbytes, "bytes", "lit", float((lit > 0).mean()), "sky", float(seen.mean()))


main()
