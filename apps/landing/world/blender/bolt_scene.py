# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""Geometry around the hero bolt, in centimetres about anchors.json `bolt`, IFC axes (Z up).

Sizes follow ISO 4017 (M20: 30 across flats, 12.5 high), ISO 7089 (washer 37 x 3) and the building's connection:
a 300 x 540 x 40 end plate, an HEB 500 beam with its web 70 mm north of the bolt, welds a 6.
"""
import math

import bpy
import numpy as np

COS, SIN = math.cos(math.radians(38)), math.sin(math.radians(38))
SLOPE = math.tan(math.radians(30))
CORNER = 30 / math.sqrt(3)
SEAT = 0.625  # x of the washer's upper face, where the head bears
PLATE = 0.925  # x of the painted face of the end plate


def place(p, at=(0.0, 0.0), turn=0.0):
    """Bolt frame in mm (X a hexagon corner, Z out of the plate) to scene centimetres; `at` is another bolt's y, z."""
    p = np.asarray(p, float)
    c, s = math.cos(turn), math.sin(turn)
    x, y, z = p[..., 0] * c - p[..., 1] * s, p[..., 0] * s + p[..., 1] * c, p[..., 2]
    return np.stack([SEAT - z / 10, at[0] + (-COS * x + SIN * y) / 10, at[1] + (SIN * x + COS * y) / 10], -1)


def mesh(name, vertices, faces, material, uv=None, smooth=False):
    """`uv` holds one pair per face corner, in face order."""
    data = bpy.data.meshes.new(name)
    data.from_pydata([tuple(map(float, v)) for v in vertices], [], [tuple(map(int, f)) for f in faces])
    layer = data.uv_layers.new(name="UVMap")
    if uv is not None:
        layer.data.foreach_set("uv", np.asarray(uv, np.float32).ravel())
    data.polygons.foreach_set("use_smooth", [smooth] * len(data.polygons))
    data.materials.append(material)
    obj = bpy.data.objects.new(name, data)
    bpy.context.collection.objects.link(obj)
    return obj


def grid(name, points, material, uv, smooth=True, flip=False):
    """A sheet from an n x m array of points with an n x m array of uv."""
    n, m = points.shape[:2]
    i = np.arange(n * m).reshape(n, m)
    faces = np.stack([i[:-1, :-1], i[1:, :-1], i[1:, 1:], i[:-1, 1:]], -1).reshape(-1, 4)
    if flip:
        faces = faces[:, ::-1]
    return mesh(name, points.reshape(-1, 3), faces, material, uv.reshape(-1, 2)[faces].reshape(-1, 2), smooth)


def head_top(x, y):
    """Height of the head over the bolt's cross-section, mm."""
    return np.minimum(12.5, 12.5 - (np.hypot(x, y) - 14.25) * SLOPE)


def smooth_head(name, material, at=(0.0, 0.0), turn=0.0, segments=384, cap=None):
    """The head as machined: a true cone, not facets. UVs run in mm; levels/bolt/metal.ts maps the page's head the same way."""
    th = np.arange(segments + 1) / segments * 2 * math.pi
    k = np.minimum(np.floor(th / (math.pi / 3)), 5)
    normal = math.pi / 6 + k * math.pi / 3
    edge = 15 / np.cos(th - normal)
    ring = np.stack([14.25 * np.cos(th), 14.25 * np.sin(th), np.full_like(th, 12.5)], -1)
    rim = np.stack([edge * np.cos(th), edge * np.sin(th), head_top(edge * np.cos(th), edge * np.sin(th))], -1)
    v, f, uv = [*ring[:-1], *rim[:-1]], [], []
    n = segments
    f.append(list(range(n)))
    uv += [(p[0], p[1]) for p in ring[:-1]]
    slant = -(edge - 14.25) / math.cos(math.radians(30))
    around = 96 / (2 * math.pi)
    for i in range(n):
        j = (i + 1) % n
        f.append([i, n + i, n + j, j])
        uv += [(th[i] * around, 0), (th[i] * around, slant[i]), (th[i + 1] * around, slant[i + 1]), (th[i + 1] * around, 0)]
    for side in range(6):
        a = math.pi / 6 + side * math.pi / 3
        low = [len(v), len(v) + 1]
        ends = [a - math.pi / 6, a + math.pi / 6]
        v += [(CORNER * math.cos(e), CORNER * math.sin(e), 0) for e in ends]
        span = segments // 6
        top = [n + (side * span + i) % n for i in range(span, -1, -1)]
        loop = [low[0], low[1], *top]
        f.append(loop)
        uv += [(-v[i][0] * math.sin(a) + v[i][1] * math.cos(a) + side * 13.7, v[i][2]) for i in loop]
    obj = mesh(name, place(np.array(v), at, turn), f, material, uv)
    if cap:
        obj.data.materials.append(cap)
        obj.data.polygons[0].material_index = 1
    return obj


def relief(name, height, material):
    """The raised marks as a height sheet, only where they stand proud of the top face."""
    size = height.shape[0]
    axis = (np.arange(size) + 0.5) / size * 30 - 15
    x, y = np.meshgrid(axis, axis)
    z = 12.5 + height - 0.004
    index = -np.ones((size, size), int)
    high = height > 0.004
    keep = high[:-1, :-1] | high[1:, :-1] | high[1:, 1:] | high[:-1, 1:]
    quads = [(r, c) for r, c in zip(*np.nonzero(keep))]
    v, f, uv = [], [], []
    for r, c in quads:
        loop = []
        for rr, cc in ((r, c), (r, c + 1), (r + 1, c + 1), (r + 1, c)):
            if index[rr, cc] < 0:
                index[rr, cc] = len(v)
                v.append((x[rr, cc], y[rr, cc], z[rr, cc]))
            loop.append(index[rr, cc])
            uv.append((x[rr, cc], y[rr, cc]))
        f.append(loop)
    return mesh(name, place(np.array(v)), f, material, uv, smooth=True)


def washer(name, material, at=(0.0, 0.0), segments=192):
    """ISO 7089 washer: stamped, so the edge is slightly rolled."""
    profile = np.array([[10.6, 0], [17.9, 0], [18.2, -0.07], [18.42, -0.26], [18.5, -0.55], [18.5, -2.6], [18.35, -3.0]])
    run = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(profile, axis=0), axis=1))])
    th = np.arange(segments + 1) / segments * 2 * math.pi
    r, t = np.meshgrid(profile[:, 0], th, indexing="ij")
    p = np.stack([r * np.cos(t), r * np.sin(t), np.repeat(profile[:, 1:2], segments + 1, 1)], -1)
    uv = np.stack([t * 112 / (2 * math.pi), np.repeat(run[:, None], segments + 1, 1)], -1)
    return grid(name, place(p, at), material, uv, flip=False)


def box(name, lo, hi, material, bevel=0.0):
    lo, hi = np.array(lo, float), np.array(hi, float)
    v = [(lo[0] if i & 1 == 0 else hi[0], lo[1] if i & 2 == 0 else hi[1], lo[2] if i & 4 == 0 else hi[2]) for i in range(8)]
    f = [(0, 2, 3, 1), (4, 5, 7, 6), (0, 1, 5, 4), (2, 6, 7, 3), (0, 4, 6, 2), (1, 3, 7, 5)]
    uv = []
    for face in f:
        c = np.array([v[i] for i in face])
        ax = [i for i in range(3) if np.ptp(c[:, i]) > 1e-9]
        uv += (c[:, ax] * 10).tolist()
    obj = mesh(name, v, f, material, uv)
    if bevel:
        mod = obj.modifiers.new("Bevel", "BEVEL")
        mod.width, mod.segments = bevel, 3
        obj.data.polygons.foreach_set("use_smooth", [True] * 6)
        obj.modifiers.new("Normals", "WEIGHTED_NORMAL")
    return obj


def weld(name, material, corner, along, sides, leg=0.85, length=40.0, seed=1):
    """A fillet weld: `corner` starts it, `along` is its direction, `sides` the two directions its legs lie in."""
    rng = np.random.default_rng(seed)
    n, m = 700, 15
    s, u = np.meshgrid(np.linspace(0, length, n), np.linspace(0, 1, m), indexing="ij")
    phase = np.cumsum(rng.normal(1, 0.16, n))[:, None] * (length / n) * 2 * math.pi / 0.19
    arc = (u - 0.5) ** 2 * 9.0
    ripple = 0.006 * np.cos(phase + arc) * np.sin(math.pi * u) ** 0.6
    wander = 0.05 * np.interp(s[:, 0], np.linspace(0, length, 60), rng.normal(0, 1, 60))[:, None]
    bulge = np.sin(math.pi * u) * (0.10 + ripple / 0.16 + wander * 0.4)
    a, b = np.array(sides[0], float), np.array(sides[1], float)
    out = (a + b) / math.sqrt(2)
    w = leg * (1 + wander * 0.8)
    p = np.array(corner) + s[..., None] * np.array(along, float) + (w * (1 - u))[..., None] * a + (w * u)[..., None] * b
    p = p + (bulge * 0.62)[..., None] * out * 0.5
    inward = np.dot(np.cross(np.array(along, float), b - a), out) < 0
    return grid(name, p, material, np.stack([s * 10, u * 10], -1), flip=bool(inward))


# The sun comes in between two window posts, so it lies on the bolt as a band and leaves the web in shade. Measured
# across the light, in cm, from the bolt: levels/bolt/metal.ts has the same band. The posts stand POSTS cm away.
BAND = (-4.6, 0.9)
POSTS = 45.0


def posts(material, to_sun):
    """Two blinds far up the light; their distance gives the band its soft edges."""
    s = np.array(to_sun, float)
    across = np.array([s[1], -s[0], 0.0])
    across /= np.linalg.norm(across)
    up = np.cross(across, s)
    for name, lo, hi in (("Post a", BAND[0] - 120, BAND[0]), ("Post b", BAND[1], BAND[1] + 120)):
        c = [s * POSTS + across * a + up * b for a, b in ((lo, -200), (hi, -200), (hi, 200), (lo, 200))]
        obj = mesh(name, c, [(0, 1, 2, 3)], material)
        obj.visible_camera = obj.visible_diffuse = obj.visible_glossy = False
