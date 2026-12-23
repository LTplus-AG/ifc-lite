# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""Fit-out the IFC file leaves open: partitions between its spaces, floors, curtains, furniture and lamps.

Rooms come from the IfcSpace bounds in terrace.json, so the fit-out follows the model when it changes.
"""
import math
import random

import bpy
import bmesh
from mathutils import Matrix

import building_room
import materials
from nodes import polyhaven_model

DOOR = 0.92
# The storey that stop 3 cuts open is seen whole, so there no two neighbours may live alike.
SEEN = "OG2"
COVERS = ((0.20, 0.24, 0.30), (0.55, 0.50, 0.42), (0.42, 0.20, 0.13), (0.62, 0.60, 0.56), (0.24, 0.29, 0.22), (0.50, 0.38, 0.17), (0.30, 0.28, 0.33), (0.36, 0.44, 0.47))
SEATS = ((0.42, 0.40, 0.36), (0.45, 0.28, 0.18), (0.22, 0.27, 0.24), (0.60, 0.57, 0.51), (0.19, 0.22, 0.28))


def link(name, mesh, material=None, at=(0, 0, 0), turn=0.0, storey="", scale=1.0):
    obj = bpy.data.objects.new(name, mesh)
    if material and not mesh.materials:
        mesh.materials.append(material)
    obj.location, obj.rotation_euler[2], obj.scale = at, turn, (scale,) * 3
    bpy.context.collection.objects.link(obj)
    obj["fitout"], obj["storey"] = name.split()[0], storey
    return obj


def soft_box(name, size, at, material, storey="", turn=0.0, bevel=0.012, segments=2, origin=(0, 0)):
    """A box with rounded edges standing on `at`; origin turns it about another point."""
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1)
    bmesh.ops.transform(bm, matrix=Matrix.Diagonal((*size, 1)), verts=bm.verts)
    if bevel:
        bmesh.ops.bevel(bm, geom=bm.edges[:], offset=min(bevel, min(size) * 0.45), segments=segments, affect="EDGES", profile=0.6)
    bmesh.ops.translate(bm, vec=(0, 0, size[2] / 2), verts=bm.verts)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    if bevel:
        mesh.polygons.foreach_set("use_smooth", [True] * len(mesh.polygons))
    c, s = math.cos(turn), math.sin(turn)
    x, y = at[0] - origin[0], at[1] - origin[1]
    return link(name, mesh, material, (origin[0] + x * c - y * s, origin[1] + x * s + y * c, at[2]), turn, storey)


def partitions(spaces, storey, z, height, inner, core):
    """Everything inside the facade that is neither a space nor the core is wall."""
    xs = sorted({round(v, 3) for s in spaces for v in (s["min"][0], s["max"][0])} | {inner[0], inner[1]})
    ys = sorted({round(v, 3) for s in spaces for v in (s["min"][1], s["max"][1])} | {inner[2], inner[3]})
    plaster = materials.plain(0.78, 0.765, 0.73)

    def taken(x, y):
        if core[0] < x < core[1] and core[2] < y < core[3]:
            return True
        return any(s["min"][0] < x < s["max"][0] and s["min"][1] < y < s["max"][1] for s in spaces)

    for thin_x in (True, False):
        a, b = (xs, ys) if thin_x else (ys, xs)
        for i in range(len(a) - 1):
            if a[i + 1] - a[i] > 0.25:
                continue
            start = None
            for j in range(len(b)):
                mid = (b[j] + b[j + 1]) / 2 if j < len(b) - 1 else None
                m = (a[i] + a[i + 1]) / 2
                solid = mid is not None and not taken(*((m, mid) if thin_x else (mid, m)))
                if solid and start is None:
                    start = b[j]
                if not solid and start is not None:
                    _wall(a[i], a[i + 1], start, b[j], thin_x, z, height, plaster, storey)
                    start = None


def _wall(t0, t1, a, b, thin_x, z, height, plaster, storey):
    if b - a < 0.2:
        return
    runs = [(a, b, 0, height)]
    if b - a > 2.4:
        d = b - 0.45 - DOOR
        runs = [(a, d, 0, height), (d + DOOR, b, 0, height), (d, d + DOOR, 2.2, height)]
        leaf = (d, (t0 + t1) / 2) if not thin_x else ((t0 + t1) / 2, d)
        soft_box("door leaf", (0.88, 0.045, 2.18), (leaf[0] + (0 if thin_x else 0.44), leaf[1] + (0.44 if thin_x else 0), z + 0.01), materials.oak(),
                 storey, math.radians(90 + 62 if thin_x else 62), 0.002, 1, origin=leaf)
    for p, q, z0, z1 in runs:
        if q - p < 0.02:
            continue
        size = (t1 - t0, q - p, z1 - z0) if thin_x else (q - p, t1 - t0, z1 - z0)
        at = ((t0 + t1) / 2, (p + q) / 2, z + z0) if thin_x else ((p + q) / 2, (t0 + t1) / 2, z + z0)
        soft_box("partition", size, at, plaster, storey, bevel=0)


def curtain(at, width, height, along_x, storey, rng, gathered=False):
    """Pleated voile on a ceiling track."""
    amp, pitch = 0.045, 0.11 if not gathered else 0.05
    n = max(24, int(width / pitch * 8))
    verts, faces = [], []
    phase = rng.uniform(0, 6)
    for i in range(n + 1):
        u = i / n * width
        off = math.sin(u / pitch * 2 * math.pi + phase + 0.6 * math.sin(u * 2.3)) * amp
        for v in (0.02, height):
            sway = off * (1.0 if v else 0.8)
            verts.append((at[0] + (u if along_x else sway), at[1] + (sway if along_x else u), at[2] + v))
        if i:
            k = 2 * i
            faces.append((k - 2, k, k + 1, k - 1))
    mesh = bpy.data.meshes.new("curtain")
    mesh.from_pydata(verts, [], faces)
    mesh.polygons.foreach_set("use_smooth", [True] * len(mesh.polygons))
    return link("curtain", mesh, materials.voile(), storey=storey)


def bed(x, y, z, turn, s, rng, tone=None):
    o, linen = (x, y), materials.plain(0.82, 0.80, 0.76, 0.95)
    cover = materials.plain(*rng.choice(((0.33, 0.36, 0.33), (0.55, 0.50, 0.42), (0.20, 0.24, 0.30))), 0.95)
    if tone:
        cover = materials.plain(*tone, 0.95)
    soft_box("bed frame", (1.66, 2.08, 0.24), (x, y, z + 0.06), materials.oak(), s, turn, origin=o)
    soft_box("bed mattress", (1.58, 2.0, 0.2), (x, y, z + 0.28), linen, s, turn, 0.06, 3, o)
    soft_box("bed cover", (1.7, 1.35, 0.09), (x, y - 0.33, z + 0.43), cover, s, turn, 0.04, 3, o)
    soft_box("bed board", (1.7, 0.05, 0.95), (x, y + 1.05, z), materials.oak(), s, turn, origin=o)
    for d in (-0.4, 0.4):
        soft_box("bed pillow", (0.66, 0.42, 0.15), (x + d, y + 0.72, z + 0.47), linen, s, turn + rng.uniform(-0.06, 0.06), 0.07, 4, o)


def sofa(x, y, z, turn, s, tone=(0.42, 0.40, 0.36)):
    o, cloth = (x, y), materials.plain(*tone, 0.95)
    soft_box("sofa base", (2.2, 0.92, 0.26), (x, y, z + 0.12), cloth, s, turn, 0.03, 3, o)
    soft_box("sofa back", (2.2, 0.2, 0.5), (x, y + 0.38, z + 0.3), cloth, s, turn, 0.06, 3, o)
    for d in (-1.04, 1.04):
        soft_box("sofa arm", (0.16, 0.92, 0.44), (x + d, y, z + 0.14), cloth, s, turn, 0.05, 3, o)
    for d in (-0.48, 0.48):
        soft_box("sofa seat", (0.93, 0.7, 0.17), (x + d, y - 0.08, z + 0.36), cloth, s, turn, 0.05, 3, o)
        soft_box("sofa cushion", (0.88, 0.18, 0.42), (x + d, y + 0.24, z + 0.5), cloth, s, turn, 0.07, 3, o)


def desk(x, y, z, turn, s, rng):
    o = (x, y)
    soft_box("desk top", (1.6, 0.75, 0.03), (x, y, z + 0.71), materials.oak(), s, turn, 0.003, 1, o)
    for dx in (-0.74, 0.74):
        for dy in (-0.33, 0.33):
            soft_box("desk leg", (0.035, 0.035, 0.71), (x + dx, y + dy, z), materials.steel("graphite"), s, turn, 0, 1, o)
    soft_box("desk screen", (0.62, 0.02, 0.36), (x, y + 0.22, z + 0.85), materials.steel("graphite"), s, turn, 0.004, 1, o)
    soft_box("desk foot", (0.2, 0.16, 0.12), (x, y + 0.24, z + 0.74), materials.aluminium("natural"), s, turn, 0.004, 1, o)
    soft_box("desk paper", (0.297, 0.21, 0.004), (x - 0.45, y - 0.1, z + 0.741), materials.plain(0.85, 0.85, 0.83), s, turn + 0.2, 0, 1, o)


def shelf(x, y, z, turn, s, rng, width=1.6, height=1.9):
    o, wood = (x, y), materials.oak()
    for k in range(6):
        soft_box("shelf board", (width, 0.3, 0.022), (x, y, z + 0.05 + k * (height - 0.07) / 5), wood, s, turn, 0, 1, o)
    for d in (-1, 0, 1):
        soft_box("shelf side", (0.022, 0.3, height), (x + d * width / 2, y, z), wood, s, turn, 0, 1, o)
    tones = [(0.55, 0.52, 0.46), (0.28, 0.07, 0.05), (0.10, 0.14, 0.20), (0.70, 0.67, 0.6), (0.16, 0.20, 0.15), (0.05, 0.05, 0.05), (0.5, 0.34, 0.12)]
    for k in range(5):
        u = -width / 2 + 0.05
        while u < width / 2 - 0.08:
            w, h = rng.uniform(0.02, 0.05), rng.uniform(0.19, 0.29)
            if rng.random() < 0.8 and abs(u) > 0.05:
                soft_box("shelf book", (w, rng.uniform(0.15, 0.22), h), (x + u, y, z + 0.072 + k * (height - 0.07) / 5), materials.plain(*rng.choice(tones)), s, turn, 0, 1, o)
            u += w + (0.002 if rng.random() < 0.85 else 0.18)


def table(x, y, z, s, rng, seats=4, size=(1.8, 0.85), turn=0.0):
    o = (x, y)
    soft_box("table top", (*size, 0.035), (x, y, z + 0.71), materials.oak(), s, turn, 0.004, 1, o)
    for dx in (-1, 1):
        for dy in (-1, 1):
            soft_box("table leg", (0.05, 0.05, 0.71), (x + dx * (size[0] / 2 - 0.08), y + dy * (size[1] / 2 - 0.08), z), materials.oak(), s, turn, 0, 1, o)
    for k in range(seats):
        side = 1 if k % 2 else -1
        dx = (k // 2 - (seats // 2 - 1) / 2) * 0.72
        chair(x + dx, y + side * (size[1] / 2 + 0.12), z, turn + (0 if side < 0 else math.pi) + rng.gauss(0, 0.12), s, o, turn)


def chair(x, y, z, turn, s, origin=None, about=0.0):
    if origin:
        c, si, dx, dy = math.cos(about), math.sin(about), x - origin[0], y - origin[1]
        x, y = origin[0] + dx * c - dy * si, origin[1] + dx * si + dy * c
    o, paint = (x, y), materials.steel("graphite")
    soft_box("chair seat", (0.43, 0.42, 0.03), (x, y, z + 0.44), materials.oak(), s, turn, 0.012, 2, o)
    soft_box("chair back", (0.42, 0.02, 0.17), (x, y - 0.2, z + 0.66), materials.oak(), s, turn, 0.008, 2, o)
    for dx in (-0.19, 0.19):
        soft_box("chair leg", (0.02, 0.02, 0.83), (x + dx, y - 0.2, z), paint, s, turn, 0, 1, o)
        soft_box("chair leg", (0.02, 0.02, 0.44), (x + dx, y + 0.18, z), paint, s, turn, 0, 1, o)


def rug(x, y, z, w, d, s, tone):
    soft_box("rug", (w, d, 0.012), (x, y, z), materials.plain(*tone, 1.0), s, 0, 0.004, 1)


def lamp(x, y, top, s, drop=1.0):
    link("lamp", polyhaven_model("modern_ceiling_lamp_01"), at=(x, y, top), storey=s)


def furnish(space, z, top, rng, lamps=True, number=0):
    """Fills one room by what its long name says it is."""
    s, name = space["storey"], space["longName"].lower()
    x0, y0, x1, y1 = space["min"][0], space["min"][1], space["max"][0], space["max"][1]
    cx, cy, south = (x0 + x1) / 2, (y0 + y1) / 2, y0 < -2
    own = number if s == SEEN else None
    cover = COVERS[own * 3 % len(COVERS)] if own is not None else None
    put = lambda asset, x, y, turn, up=0.0: link("model " + asset, polyhaven_model(asset), at=(x, y, z + up), turn=turn, storey=s)
    if "studio" in name or "corner" in name:
        wide, back = x1 - x0 > 6.5, 1 if south else -1
        flip = 0 if south else math.pi
        rear = y1 - 0.02 if south else y0 + 0.02
        rug(cx + 0.3, cy - back * 0.7, z, 2.6, 1.9, s, rng.choice(((0.50, 0.45, 0.38), (0.32, 0.30, 0.29), (0.42, 0.24, 0.17))))
        if wide:
            bed(x0 + 1.15, rear - back * 1.15, z, flip, s, rng, cover)
            cloth = rng.choice(((0.42, 0.40, 0.36), (0.22, 0.27, 0.24), (0.45, 0.28, 0.18)))
            sofa(cx + 0.3, cy + back * 0.55, z, flip, s, cloth if own is None else SEATS[own * 2 % len(SEATS)])
            put("modern_coffee_table_01", cx + 0.3, cy - back * 0.75, 0.0)
            put("mid_century_lounge_chair", cx + 1.9, cy - back * 0.8, -1.9 + flip)
            if own is not None and own % 2:
                table(x1 - 1.6, cy + back * 0.1, z, s, rng, 4, (1.35, 1.1), 0.12)
            else:
                table(x1 - 1.55, cy + back * 0.3, z, s, rng, 4, turn=math.pi / 2)
            shelf(cx + 0.4, rear - back * 0.17, z, flip, s, rng, 2.2)
        else:
            bed(x0 + 1.05, rear - back * 1.15, z, flip, s, rng, cover)
            if own is not None and own % 2:  # The neighbour works at the window and reads by the wall.
                desk(cx + 0.7, cy - back * 1.35, z, flip + math.pi, s, rng)
                chair(cx + 0.55, cy - back * 0.75, z, flip + math.pi + 0.3, s)
                put("mid_century_lounge_chair", x1 - 0.9, cy + back * 0.4, -2.0 + flip)
                rug(x1 - 1.3, cy + back * 0.3, z, 1.5, 1.9, s, (0.42, 0.24, 0.17))
            else:
                desk(x1 - 0.95, cy, z, math.pi / 2 * -1, s, rng)
                chair(x1 - 1.55, cy + 0.1, z, -math.pi / 2 + 0.4, s)
                put("modern_arm_chair_01", cx, cy - back * 1.2, 2.4 + flip)
            shelf(x1 - 1.0, rear - back * 0.17, z, flip, s, rng, 1.6)
        put("potted_plant_02", x1 - 0.5, y0 + 0.55 if south else y1 - 0.55, rng.uniform(0, 6))
        if lamps:
            lamp(cx + (1.4 if wide else 0), cy, top, s)
    elif "caf" in name:
        for k in range(5):
            table(x0 + 1.4 + k * 1.75, y0 + 1.15 + (k % 2) * 1.6, z, s, rng, 2, (0.75, 0.75), rng.uniform(0, 0.4))
        soft_box("bar", (4.6, 0.65, 1.08), (cx + 0.6, y1 - 0.85, z), materials.larch(board=0.06, silver=0.0), s, bevel=0.004, segments=1)
        for k in range(3 if lamps else 0):
            lamp(cx - 1.2 + k * 1.6, y1 - 0.9, top, s)
    elif "hall" in name:
        soft_box("bench", (3.2, 0.5, 0.45), (cx, y1 - 0.5, z), materials.oak(), s, bevel=0.006)
        put("potted_plant_02", x0 + 0.7, y0 + 0.6, 1.0)
        for k in range(3 if lamps else 0):
            lamp(x0 + 2 + k * 3.2, cy, top, s)
    elif "bicycle" in name or "store" in name:
        shelf(cx, y1 - 0.2, z, 0, s, rng, 2.4)


def build(data, room, seed=5):
    """`data` is terrace.json, `room` the work folder of stop 4, whose corner room is the same here."""
    rng = random.Random(seed)
    names = [e["name"] for e in data["elements"]]
    has_walls, has_lamps = any("Partition" in n for n in names), any("Luminaire" in n for n in names)
    by_storey = {}
    for space in data["spaces"]:
        by_storey.setdefault(space["storey"], []).append({**space, **space["bounds"]})
    for storey, spaces in by_storey.items():
        z, top = spaces[0]["min"][2], spaces[0]["max"][2]
        inner = (min(s["min"][0] for s in spaces), max(s["max"][0] for s in spaces), min(s["min"][1] for s in spaces), max(s["max"][1] for s in spaces))
        if not has_walls:
            partitions(spaces, storey, z, top - z, inner, (-3.25, 3.25, 0.0, 5.0))
        for number, space in enumerate(spaces):
            (x0, y0, _), (x1, y1, _) = space["min"], space["max"]
            name = space["longName"].lower()
            before = set(bpy.data.objects)
            living = "studio" in name or "corner" in name
            floor = materials.oak() if living else materials.concrete("screed", tone=0.8)
            soft_box("floor", (x1 - x0, y1 - y0, 0.012), ((x0 + x1) / 2, (y0 + y1) / 2, z), floor, storey, bevel=0)
            furnish(space, z + 0.012, top, rng, not has_lamps, number)
            if living or "caf" in name:
                _curtains(space, z, top - z, inner, storey, rng)
            if building_room.is_room(space):
                # Furnished all the same, so that the rooms after it get the same chances as ever.
                for obj in set(bpy.data.objects) - before:
                    bpy.data.objects.remove(obj)
                building_room.build(room)
    outside(data["elements"])
    return by_storey


def outside(elements):
    """A table and two chairs on every paved terrace."""
    for i, e in enumerate(e for e in elements if "Terrace paving" in e["name"] and e.get("bounds")):
        (x0, y0, _), (_, y1, top) = e["bounds"]["min"], e["bounds"]["max"]
        for k, y in enumerate((y0 + 2.6 + i * 0.7, y1 - 2.4)):
            link("model outdoor", polyhaven_model("outdoor_table_chair_set_01"), at=(x0 + 1.25, y, top), turn=0.35 - 0.8 * k + i, storey=e["name"].split()[0])


def _curtains(space, z, height, inner, storey, rng):
    (x0, y0, _), (x1, y1, _) = space["min"], space["max"]
    sides = []
    if abs(y0 - inner[2]) < 0.05:
        sides.append((True, x0, x1, y0 + 0.16))
    if abs(y1 - inner[3]) < 0.05:
        sides.append((True, x0, x1, y1 - 0.16))
    if abs(x1 - inner[1]) < 0.05:
        sides.append((False, y0, y1, x1 - 0.16))
    for along_x, a, b, fixed in sides:
        u = a + 0.05
        while u < b - 0.5:
            bay = min(1.62, b - 0.05 - u)
            roll = rng.random()
            if roll < 0.3:
                curtain((u, fixed, z) if along_x else (fixed, u, z), bay, height, along_x, storey, rng)
            elif roll < 0.62:
                curtain((u, fixed, z) if along_x else (fixed, u, z), 0.42, height, along_x, storey, rng, True)
            u += 1.625
