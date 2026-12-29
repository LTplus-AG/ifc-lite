# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""The fillet welds of the connection: each one runs in one go around its profile, flange, root radius, web and back.

Sizes as in the IFC file: a 6 on the web, a 8 on the flanges, so legs of 8.5 and 11.3 mm.
"""
import math
import random

import bmesh
from mathutils import Vector

from node_steel import BEAM, COLUMN, PLATE
from space_kit import Part

WEB, FLANGE = 0.0085, 0.0113
STRIP = "strip"


def _around(tip, web, low, high, r, step, flange=FLANGE, thin=WEB):
    """The inside of one half of an I section as [((across, along), outward normal, leg)], `step` apart, from tip to tip."""
    s = 1 if tip > web else -1
    side, arc = abs(tip - web) - r, r * math.pi / 2
    tall, corner = high - low - 2 * r, web + s * r
    total = 2 * side + 2 * arc + tall
    out = []
    count = round(total / step)
    for i in range(count + 1):
        d = total * i / count
        lower = d > total / 2
        d = min(d, total - d)  # The lower half mirrors the upper one.
        if d < side:
            p, n, leg = (tip - s * d, high), (0, -1), flange
        elif d < side + arc:
            t = (d - side) / r
            p, n = (corner - s * r * math.sin(t), high - r + r * math.cos(t)), (s * math.sin(t), -math.cos(t))
            k = (d - side) / arc
            leg = flange + (thin - flange) * k * k * (3 - 2 * k)
        else:
            p, n, leg = (web, high - r - (d - side - arc)), (s, 0), thin
        out.append(((p[0], low + high - p[1]), (n[0], -n[1]), leg) if lower else (p, n, leg))
    return out


def _bead(part, mark, path, away, seed, points):
    """One weld along `path` [(point, normal, leg)]. One leg lies along `away`, the other along the normal.

    Slightly convex, with crescents behind the arc about 2.4 mm apart, uneven like a hand-guided MAG weld. It runs out
    round at both ends, into a shallow crater at the last one. Returns the way out of the steel for each face.
    """
    rng = random.Random(seed)
    away = Vector(away)
    path = [(Vector(p), Vector(n), leg) for p, n, leg in path]
    step = (path[1][0] - path[0][0]).length
    length = step * (len(path) - 1)
    waves = [(rng.uniform(0.006, 0.05), rng.uniform(0, 6.28), rng.uniform(0.3, 1)) for _ in range(6)]
    wander = lambda s, k: sum(w * math.sin(s / l + p + k * 1.7) for l, p, w in waves) / 3
    pitch, phase, rows, out = max(0.0024, 3.2 * step), 0.0, [], []
    for i, (p, n, leg) in enumerate(path):
        s = step * i
        phase += step / (pitch * (1 + 0.42 * wander(s, 5) + 0.16 * math.sin(s / 0.0031 + seed)))
        first, last = s / (1.1 * leg), (length - s) / (1.3 * leg)
        end = max(0.0, 1 - min(1.0, first, last))
        size = leg * max(0.12, math.sqrt(1 - end * end))
        crater = 0.11 * math.exp(-(((length - s) / leg - 1.0) / 0.4) ** 2)
        height = 0.00017 * (1 + 0.55 * wander(s, 7) + 0.3 * math.sin(s / 0.0043 + 2 * seed)) * size / leg
        skew = 0.12 * wander(s, 8)
        row = []
        for j in range(points + 1):
            q = j / points
            bulge = math.sin(math.pi * q)
            turn = math.tau * (phase + 0.8 * (2 * (q - skew) - 1) ** 2)
            ripple = math.sin(turn + 0.6 * math.sin(turn))
            la, lb = (size * (1 + 0.05 * wander(s, k)) + 0.00012 * ripple for k in (1, 2))
            # The toes go a little into the steel, so no light comes in under them.
            flat = p + away * (la * (1 - q) - 0.00015 * q) + n * (lb * q - 0.00015 * (1 - q))
            lift = size * (0.17 + 0.03 * wander(s, 3) - crater) * bulge + height * ripple * bulge ** 0.6
            row.append(part.bm.verts.new(flat + (away + n).normalized() * lift))
        rows.append(row)
    for i in range(len(rows) - 1):
        for j in range(points):
            f = part.bm.faces.new((rows[i][j], rows[i][j + 1], rows[i + 1][j + 1], rows[i + 1][j]))
            f.smooth, f[mark] = True, 1
            out.append(away + path[i][1])
            for loop, (u, v) in zip(f.loops, ((i, j), (i, j + 1), (i + 1, j + 1), (i + 1, j))):
                loop[part.uv].uv = (step * u / part.tile, (v / points * WEB * 1.5 + seed * 0.02) / part.tile)
    return out


def _line(p0, p1, normal, leg, step):
    p0, p1 = Vector(p0), Vector(p1)
    count = round((p1 - p0).length / step)
    return [(p0.lerp(p1, i / count), normal, leg) for i in range(count + 1)]


def _ring(side, step):
    """The weld round one half of the beam: under the upper flange, down the web, along the lower one."""
    b, x = BEAM, PLATE["x0"]
    half = _around(b["y"] + side * (b["b"] / 2 - 0.002), b["y"] + side * b["tw"] / 2, b["z"] - b["h"] / 2 + b["tf"], b["z"] + b["h"] / 2 - b["tf"], b["r"], step)
    return [((x, u, v), (0, *n), leg) for (u, v), n, leg in half]


def beside_hero(material, step=0.0007, points=10):
    """The one weld the bolt stop shows, on the hero's side of the web. The same bead as in `welds`."""
    part = Part("Weld", material)
    mark = part.bm.faces.layers.int.new(STRIP)
    return _close(part, [_bead(part, mark, _ring(-1, step), (-1, 0, 0), 3, points)])


def welds(material, step=0.0007, points=10):
    """Beam to end plate and stiffeners to column, only where a camera in the room can see them."""
    b, c, x = BEAM, COLUMN, PLATE["x0"]
    part = Part("Welds", material)
    mark = part.bm.faces.layers.int.new(STRIP)
    top, bottom, half = b["z"] + b["h"] / 2, b["z"] - b["h"] / 2, b["b"] / 2 - 0.002
    west, beads = (-1, 0, 0), []
    for z, normal in ((top, (0, 0, 1)), (bottom, (0, 0, -1))):
        beads.append((_line((x, b["y"] + half, z), (x, b["y"] - half, z), normal, FLANGE, step), west, points))
    for side in (-1, 1):
        beads.append((_ring(side, step), west, points))
    # The stiffeners stand further back, so a coarser bead does.
    inner, coarse = c["h"] / 2 - c["tf"], step * 1.5
    ring = _around(c["y"] - c["b"] / 2 + 0.014, c["y"] - c["tw"] / 2, c["x"] - inner, c["x"] + inner, c["r"], coarse, WEB)
    for z in (bottom + b["tf"] / 2, top - b["tf"] / 2):
        for up in (1, -1):
            beads.append(([((v, u, z + up * 0.010), (n[1], n[0], 0), leg) for (u, v), n, leg in ring], (0, 0, up), max(3, points * 2 // 3)))
    return _close(part, [_bead(part, mark, path, away, seed + 1, across) for seed, (path, away, across) in enumerate(beads)])


def _close(part, beads):
    """Ends the object with every bead facing out of the steel. `beads` holds what `_bead` gave back."""
    out, ends = [], [0]
    for ways in beads:
        out += ways
        ends.append(len(out))
    obj = part.done(None)
    # A bead has no floor, so Blender guesses which side is out; the page draws only that one.
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.faces.ensure_lookup_table()
    turned = 0
    for first, last in zip(ends, ends[1:]):
        faces = bm.faces[first:last]
        if sum(f.normal.dot(d) * f.calc_area() for f, d in zip(faces, out[first:last])) < 0:
            bmesh.ops.reverse_faces(bm, faces=faces)
            turned += len(faces)
    bm.to_mesh(obj.data)
    bm.free()
    print(f"[node] {turned} of {ends[-1]} weld faces turned outwards")
    obj.data.shade_smooth()
    return obj


def lay(mesh):
    """Gives each weld its own straight strip in the atlas: cut up by angle, its small pieces take colour from their neighbours."""
    mark = mesh.attributes.get(STRIP)
    if mark:
        drawn, atlas = mesh.uv_layers["UVMap"].data, mesh.uv_layers["Lightmap"].data
        for i in [i for p, m in zip(mesh.polygons, mark.data) if m.value for i in p.loop_indices]:
            atlas[i].uv = drawn[i].uv
