# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""The steel of the corner room: HEB 360 column, HEB 500 transfer beam, end plate, stiffeners, eight M20 bolts.

IFC coordinates. The heads are in node_bolts.py, the welds in node_welds.py.
"""
import math
import random

import bmesh
from mathutils import Vector
from mathutils.geometry import delaunay_2d_cdt

from space_kit import Part, section

COLUMN = {"x": 9.75, "y": -3.25, "h": 0.360, "b": 0.300, "tw": 0.0125, "tf": 0.0225, "r": 0.027}
BEAM = {"y": -3.25, "z": 9.35, "h": 0.500, "b": 0.300, "tw": 0.0145, "tf": 0.028, "r": 0.027}
PLATE = {"x0": 9.52925, "x1": 9.570, "y": (-3.40, -3.10), "z": (9.08, 9.62)}
BOLT_Y = (-3.32, -3.18)
BOLT_Z = (9.18, 9.28, 9.42, 9.52)
HERO = (-3.32, 9.42)
FLOOR, SOFFIT, WEST_WALL = 6.8, 9.9, 3.25


def frame(material, west=WEST_WALL, low=FLOOR, high=SOFFIT):
    """Column, beam, plate and stiffeners as separate objects."""
    c, b = COLUMN, BEAM
    made = []
    col = Part("Column", material)
    ring = section(c["h"] and c["h"], c["b"], c["tw"], c["tf"], c["r"])
    col.sweep(ring, [((c["x"], c["y"], z), (0, 1, 0), (1, 0, 0)) for z in (low, high - 0.025)])
    col.box(c["x"] - 0.21, c["x"] + 0.21, c["y"] - 0.18, c["y"] + 0.18, high - 0.025, high, bevel=0.002)
    if low <= FLOOR:
        col.box(c["x"] - 0.24, c["x"] + 0.24, c["y"] - 0.21, c["y"] + 0.21, FLOOR, FLOOR + 0.03, bevel=0.002)
    made.append(col.done(35))
    beam = Part("Beam", material)
    ring = section(b["h"], b["b"], b["tw"], b["tf"], b["r"])
    beam.sweep(ring, [((x, b["y"], b["z"]), (0, 1, 0), (0, 0, 1)) for x in (west, PLATE["x0"])])
    made.append(beam.done(35))
    plate = Part("EndPlate", material)
    plate.box(PLATE["x0"], PLATE["x1"], *PLATE["y"], *PLATE["z"], bevel=0.0015, axis=2)
    made.append(plate.done(35))
    ribs = Part("Stiffeners", material)
    inner = c["h"] / 2 - c["tf"]
    for z in (b["z"] - b["h"] / 2 + b["tf"] / 2, b["z"] + b["h"] / 2 - b["tf"] / 2):
        for side in (-1, 1):
            y0, y1 = sorted((c["y"] + side * (c["tw"] / 2 + 0.0005), c["y"] + side * (c["b"] / 2 - 0.012)))
            ribs.box(c["x"] - inner, c["x"] + inner, y0, y1, z - 0.010, z + 0.010, bevel=0.0012)
    if west < 8.4:  # The stub that brings down the set-back column above, with its stiffeners in the beam.
        stub = section(0.200, 0.200, 0.009, 0.015, 0.018)
        ribs.sweep(stub, [((8.45, b["y"], z), (0, 1, 0), (1, 0, 0)) for z in (b["z"] + b["h"] / 2 + 0.02, SOFFIT)])
        ribs.box(8.32, 8.58, b["y"] - 0.13, b["y"] + 0.13, b["z"] + b["h"] / 2, b["z"] + b["h"] / 2 + 0.02, bevel=0.0015)
        for x in (8.3575, 8.5425):
            for side in (-1, 1):
                y0, y1 = sorted((b["y"] + side * (b["tw"] / 2 + 0.0005), b["y"] + side * (b["b"] / 2 - 0.006)))
                ribs.box(x - 0.0075, x + 0.0075, y0, y1, b["z"] - b["h"] / 2 + b["tf"], b["z"] + b["h"] / 2 - b["tf"], bevel=0.0012)
    made.append(ribs.done(35))
    return made


def _skin(part, rings):
    n = len(rings[0])
    for a, b in zip(rings, rings[1:]):
        for i in range(n):
            k = (i + 1) % n
            verts = [a[i], a[k], b[k], b[i]] if a[i] is not a[k] else [a[i], b[k], b[i]]
            f = part.bm.faces.new(verts)
            f.smooth = True
            part.map([f])


def tail(part, y, z, turn):
    """Nut, washer and thread behind the column flange."""
    x = 9.5925
    for r0, r1, a, b, sides, spin in ((0.0185, 0.0185, x, x + 0.003, 32, 0), (0.0173, 0.0173, x + 0.003, x + 0.021, 6, turn), (0.0098, 0.0092, x + 0.021, x + 0.030, 20, 0)):
        rings = [[part.bm.verts.new((px, y + math.cos(math.tau * i / sides + spin) * r, z + math.sin(math.tau * i / sides + spin) * r)) for i in range(sides)] for px, r in ((a, r0), (b, r1))]
        _skin(part, rings)
        part.map([part.bm.faces.new(rings[-1])])


def _strip(points, width, seed):
    """The outline of one marker line as quads [(4 corners)], uneven in width and thinner at the end."""
    rng = random.Random(seed)
    path = []
    for (ay, az), (by, bz) in zip(points, points[1:]):
        n = max(2, int(math.hypot(by - ay, bz - az) / 0.0008))
        path += [(ay + (by - ay) * i / n, az + (bz - az) * i / n) for i in range(n)]
    path.append(points[-1])
    left, right = [], []
    # The nib presses now more, now less: the width swells over about 4 mm, or the edge would look sawn from close by.
    knots = [rng.uniform(-0.10, 0.10) for _ in range(len(path) // 5 + 2)]
    for i, (y, z) in enumerate(path):
        ease = (1 - math.cos(math.pi * (i % 5) / 5)) / 2
        swell = knots[i // 5] * (1 - ease) + knots[i // 5 + 1] * ease
        ny, nz = path[min(i + 1, len(path) - 1)][0] - path[max(i - 1, 0)][0], path[min(i + 1, len(path) - 1)][1] - path[max(i - 1, 0)][1]
        k = math.hypot(ny, nz) or 1
        w = width / 2 * (1 + 0.10 * math.sin(i * 0.31) + swell) * (1 - 0.35 * (i / len(path)) ** 3)
        left.append((y - nz / k * w, z + ny / k * w))
        right.append((y + nz / k * w, z - ny / k * w))
    return [(left[i], left[i + 1], right[i + 1], right[i]) for i in range(len(path) - 1)]


def union(quads):
    """One flat triangulation of overlapping quads: ([(a, b)], [(i, j, k)]). Works in millimetres, where the solver is exact enough."""
    corners = [Vector((a * 1000, b * 1000)) for quad in quads for a, b in quad]
    faces = [tuple(range(4 * i, 4 * i + 4)) for i in range(len(quads))]
    points, _, triangles, *_ = delaunay_2d_cdt(corners, [], faces, 1, 1e-4)

    # Each quad as two triangles, so that one twisted in a sharp bend counts as well.
    halves = [(corners[q], corners[q + e], corners[q + e + 1]) for q in range(0, len(corners), 4) for e in (1, 2)]

    def drawn(triangle):
        """Whether its middle lies in a quad: the solver also fills what lines enclose, such as the inside of a 0."""
        x, y = (sum(points[i][k] for i in triangle) / 3 for k in (0, 1))
        for a, b, c in halves:
            sides = [(q.x - p.x) * (y - p.y) - (q.y - p.y) * (x - p.x) for p, q in ((a, b), (b, c), (c, a))]
            if min(sides) >= -1e-6 or max(sides) <= 1e-6:
                return True
        return False

    return [(p[0] / 1000, p[1] / 1000) for p in points], [t for t in triangles if drawn(t)]


def stroke(name, material, points, width, x=PLATE["x0"], lift=0.0003, seed=3, web=None):
    """Paint-marker lines on the end plate through [(y, z)], or through a list of such lines, united into one surface so that
    nothing overlaps where they cross. With `web` (a y) the points are [(x, z)] on the south face of the beam web instead."""
    place = (lambda a, b: (x - lift, a, b)) if web is None else (lambda a, b: (a, web - lift, b))
    out = Vector((-1, 0, 0) if web is None else (0, -1, 0))
    lines = [points] if isinstance(points[0][0], (int, float)) else points
    flat, triangles = union([quad for i, line in enumerate(lines) for quad in _strip(line, width, seed + i)])
    part = Part(name, material)
    verts = [part.bm.verts.new(place(a, b)) for a, b in flat]
    for t in triangles:
        part.bm.faces.new([verts[i] for i in t])
    # One face, only its outline left: the slivers of a sharp bend would come out of the bake as dark hairs.
    bmesh.ops.dissolve_limit(part.bm, angle_limit=0.01, verts=part.bm.verts[:], edges=part.bm.edges[:])
    part.bm.normal_update()
    part.map(part.bm.faces[:])
    made = part.done(None)
    # done() turns a flat sheet's normals to either side: a stroke must face away from the steel.
    if made.data.polygons[0].normal.dot(out) < 0:
        made.data.flip_normals()
    return made


def bend(points, n=10):
    """Catmull-Rom through a few hand-placed points, so marker strokes are not straight."""
    pts = [points[0], *points, points[-1]]
    out = []
    for p0, p1, p2, p3 in zip(pts, pts[1:], pts[2:], pts[3:]):
        for i in range(n):
            t = i / n
            out.append(tuple(0.5 * ((2 * b) + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t ** 3)
                             for a, b, c, d in zip(p0, p1, p2, p3)))
    out.append(points[-1])
    return out
