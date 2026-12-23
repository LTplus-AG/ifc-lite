# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""The garden around the building: gravel court, paving, beds with grasses and shrubs, trees, things people leave."""
import math
import random

import bpy
from mathutils import Vector

import building_shore
import materials
import trees
from nodes import polyhaven_model

# Zones as (material, x0, x1, y0, y1, height). Later zones lie on top.
GROUND = [
    ("gravel", -26.2, 53.2, -40.2, 21.2, -0.012),
    ("grass", -26.2, 30.6, -16.6, 14.6, -0.006),
    ("grass", -22.0, 30.6, -34.0, -19.0, -0.006),
    ("grass", 33.6, 53.2, -34.0, 14.6, -0.006),
    ("gravel", -17, 19, -16.8, 9.5, 0.0),
    ("paving", -15.0, 16.0, -9.6, -6.9, 0.02),
    ("paving", 13.4, 16.0, -6.9, 9.0, 0.02),
]
LAWNS = [(-60, 30.5, -16.5, 14.5), (-21.9, 30.5, -33.9, -19.1), (33.7, 53.0, -33.9, 14.5)]
BEDS = [(-12.0, -1.5, -13.6, -10.8), (2.2, 9.6, -13.9, -11.2), (16.9, 18.7, -8.5, 7.0), (12.2, 15.4, -16.4, -14.0)]
# Marigolds along the path, as on the aerial photograph.
FLOWERS = [(-48.0, -26.5, 12.2, 13.8), (-10.5, 11.5, 12.2, 13.8), (27.0, 28.6, -8.5, 4.5)]
TABLES = ((4.7, -8.5), (7.0, -8.15), (9.2, -8.6))
HEDGES = [(-26.0, 20.6, 29.0, 20.6), (34.2, 20.6, 53.0, 20.6), (53.0, 20.2, 53.0, -20.0)]
# x, y, seed, height, stems. Nothing tall south of the house: the rooms look onto the lake.
TREES = [(-8.8, -12.0, 5, 7.8, 4), (17.9, 3.2, 14, 8.6, 3), (-18.8, -2.0, 9, 9.6, 3)]


def _add(name, mesh, material=None, location=(0, 0, 0), turn=0.0, scale=1.0):
    obj = bpy.data.objects.new(name, mesh)
    if material and not mesh.materials:
        mesh.materials.append(material)
    obj.location, obj.scale = location, (scale,) * 3
    obj.rotation_euler[2] = turn
    bpy.context.collection.objects.link(obj)
    obj["ground"] = name.split()[0]
    return obj


def scatter(name, child, spots, tag="plant"):
    """Many copies of one mesh as face instances of a single object: (x, y, z, turn, scale) each. Fast to build."""
    verts, faces = [], []
    for x, y, z, turn, scale in spots:
        c, s, h = math.cos(turn), math.sin(turn), scale / 2
        k = len(verts)
        # The first edge sets the instance's turn, the square root of the area its scale.
        verts += [(x + c * u - s * v, y + s * u + c * v, z) for u, v in ((-h, -h), (h, -h), (h, h), (-h, h))]
        faces.append((k, k + 1, k + 2, k + 3))
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts, [], faces)
    host = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(host)
    host.instance_type, host.use_instance_faces_scale, host.show_instancer_for_render = "FACES", True, False
    host["scatter"] = tag
    for part in child if isinstance(child, (list, tuple)) else [child]:
        obj = bpy.data.objects.new(f"{name} one", part)
        obj.parent = host
        obj["scatter"] = tag
        bpy.context.collection.objects.link(obj)
    return host


def slab(name, x0, x1, y0, y1, z, material, cells=1):
    mesh = bpy.data.meshes.new(name)
    n = max(1, cells)
    verts = [(x0 + (x1 - x0) * i / n, y0 + (y1 - y0) * j / n, z) for j in range(n + 1) for i in range(n + 1)]
    faces = [(j * (n + 1) + i, j * (n + 1) + i + 1, (j + 1) * (n + 1) + i + 1, (j + 1) * (n + 1) + i) for j in range(n) for i in range(n)]
    mesh.from_pydata(verts, [], faces)
    return _add(name, mesh, material)


def box(name, size, at, material, turn=0.0):
    w, d, h = (s / 2 for s in size)
    mesh = bpy.data.meshes.new(name)
    verts = [(x, y, z) for z in (-h, h) for y in (-d, d) for x in (-w, w)]
    mesh.from_pydata(verts, [], [(0, 2, 3, 1), (4, 5, 7, 6), (0, 1, 5, 4), (2, 6, 7, 3), (0, 4, 6, 2), (1, 3, 7, 5)])
    return _add(name, mesh, material, at, turn)


def _library():
    """Meshes that repeat: grasses, shrubs, fallen leaves."""
    lib = {"tuft": [], "shrub": [], "low": []}
    for i in range(5):
        for kind, tone, args in (("tuft", ("straw", "olive", "olive")[i % 3], dict(blades=150, height=0.95, radius=0.13, droop=0.75)),
                                 ("low", ("olive", "green")[i % 2], dict(blades=110, height=0.4, radius=0.16, droop=1.0))):
            verts, faces = trees.tuft(40 + i, **args)
            mesh = bpy.data.meshes.new(f"{kind} {i}")
            mesh.from_pydata(verts, [], faces)
            mesh.materials.append(materials.leaf(tone))
            lib[kind].append(mesh)
        verts, faces = trees.shrub(60 + i, 0.75, 2600, 0.042)
        mesh = bpy.data.meshes.new(f"shrub {i}")
        mesh.from_pydata(verts, [], faces)
        mesh.materials.append(materials.leaf(("green", "linden", "olive", "green", "plane")[i]))
        lib["shrub"].append(mesh)
    return lib


def plant(lib, rng, x0, x1, y0, y1, z, density=5.5, tall=0.55):
    """Fills a bed: drifts of tall grass, low sedge between, a few shrubs."""
    spots = {}
    for _ in range(max(1, int((x1 - x0) * (y1 - y0) * density))):
        x, y = rng.uniform(x0, x1), rng.uniform(y0, y1)
        drift = math.sin(x * 0.9 + y * 1.7) + math.sin(x * 0.37 - y * 0.8 + 2)
        kind = "tuft" if drift > 0.9 - tall * 1.5 and rng.random() < 0.75 else "shrub" if rng.random() < 0.16 else "low"
        spots.setdefault((kind, rng.randrange(len(lib[kind]))), []).append((x, y, z, rng.uniform(0, 6.28), rng.uniform(0.7, 1.2)))
    for (kind, i), at in spots.items():
        scatter(f"plant {kind}", lib[kind][i], at)


def lawn(rng, x0, x1, y0, y1, holes, step=0.42):
    """Mown grass as patches of real blades, thick enough to catch the low sun."""
    patches = []
    for i in range(4):
        verts, faces = trees.tuft(90 + i, blades=520, height=0.07, radius=0.36, width=0.0035, droop=1.1)
        mesh = bpy.data.meshes.new(f"lawn {i}")
        mesh.from_pydata(verts, [], faces)
        mesh.materials.append(materials.leaf("lawn"))
        patches.append(mesh)
    spots = [[] for _ in patches]
    y = y0
    while y < y1:
        x = x0
        while x < x1:
            if not any(a - 0.2 < x < b + 0.2 and c - 0.2 < y < d + 0.2 for a, b, c, d in holes):
                rng.choice(spots).append((x + rng.uniform(-0.1, 0.1), y + rng.uniform(-0.1, 0.1), -0.05, rng.uniform(0, 6.28), rng.uniform(0.85, 1.2)))
            x += step
        y += step
    for patch, at in zip(patches, spots):
        scatter("lawn", patch, at, "lawn")


def leaflets(rng):
    """A few leaves the trees have dropped on the gravel, most of them close to the stems."""
    dropped = trees.shrub(31, 0.3, 14, 0.055)
    spots = {"plane": [], "gold": []}
    for x, y, reach, count in [(t[0], t[1], 4.5, 120) for t in TREES] + [(37.0, 5.0, 7.0, 420), (39.0, -6.0, 6.0, 340), (32.1, -24.0, 3.5, 160)]:
        for _ in range(count):
            way, off = rng.uniform(0, 6.28), abs(rng.gauss(0, reach * 0.6))
            spots["gold" if rng.random() < 0.3 else "plane"].append((x + off * math.cos(way), y + off * math.sin(way), 0.004, rng.uniform(0, 6.28), rng.uniform(0.7, 1.2)))
    for tone, at in spots.items():
        verts, faces = dropped
        mesh = bpy.data.meshes.new(f"dropped {tone}")
        mesh.from_pydata([(x, y, 0.008 + 0.02 * (i % 4 == 2)) for i, (x, y, _) in enumerate(verts)], [], faces)
        mesh.materials.append(materials.leaf(tone))
        scatter("lawn dropped", mesh, at, "lawn")


def clover(rng):
    """White clover in the lawn, in patches near the paths where it gets trodden."""
    spots, kept = [], [(-17, 19, -17.5, 9.5)] + FLOWERS
    for x0, x1, y0, y1 in LAWNS:
        for _ in range(int((x1 - x0) * (y1 - y0) / 55)):
            cx, cy, reach = rng.uniform(x0, x1), rng.uniform(y0, y1), rng.uniform(0.5, 1.8)
            for _ in range(int(26 * reach)):
                x, y = rng.gauss(cx, reach), rng.gauss(cy, reach * 0.6)
                if x0 < x < x1 and y0 < y < y1 and not any(a < x < b and c < y < d for a, b, c, d in kept):
                    spots.append((x, y, 0.0, rng.uniform(0, 6.28), rng.uniform(0.7, 1.2)))
    ring = [(0.011 * math.cos(a * math.pi / 3) * r, 0.011 * math.sin(a * math.pi / 3) * r, z) for z, r in ((0.045, 0.6), (0.054, 1.0), (0.064, 0.6)) for a in range(6)]
    mesh = bpy.data.meshes.new("clover")
    mesh.from_pydata(ring, [], [(r + k, r + (k + 1) % 6, r + 6 + (k + 1) % 6, r + 6 + k) for r in (0, 6) for k in range(6)] + [tuple(range(12, 18))])
    mesh.materials.append(materials.plain(0.62, 0.61, 0.54, 0.8))
    scatter("lawn clover", mesh, spots, "lawn")


def bicycle(x, y, turn, colour):
    """Two wheels, a frame and bars: enough to read as a bicycle at sixty metres."""
    parts = []
    paint, dark = materials.steel(colour), materials.steel("graphite")

    def tube(a, b, r, material):
        a, b = Vector(a), Vector(b)
        bpy.ops.mesh.primitive_cylinder_add(vertices=8, radius=r, depth=(b - a).length, location=(a + b) / 2)
        o = bpy.context.object
        o.rotation_euler = (b - a).to_track_quat("Z", "Y").to_euler()
        o.data.materials.append(material)
        parts.append(o)

    for wx in (-0.52, 0.52):
        bpy.ops.mesh.primitive_torus_add(major_radius=0.34, minor_radius=0.016, major_segments=36, minor_segments=6, location=(wx, 0, 0.35), rotation=(math.pi / 2, 0, 0))
        bpy.context.object.data.materials.append(dark)
        parts.append(bpy.context.object)
        for k in range(9):
            a = math.pi * k / 9
            tube((wx - 0.33 * math.cos(a), 0, 0.35 - 0.33 * math.sin(a)), (wx + 0.33 * math.cos(a), 0, 0.35 + 0.33 * math.sin(a)), 0.0012, dark)
    bb, seat, head, hub = (-0.08, 0, 0.3), (-0.22, 0, 0.8), (0.36, 0, 0.78), (-0.52, 0, 0.35)
    for a, b, r in ((bb, seat, 0.016), (bb, head, 0.018), (seat, head, 0.015), (hub, bb, 0.01), (hub, seat, 0.009), (head, (0.52, 0, 0.35), 0.013), (seat, (-0.25, 0, 0.93), 0.012), (head, (0.33, 0, 0.98), 0.012)):
        tube(a, b, r, paint)
    tube((0.33, -0.26, 1.0), (0.33, 0.26, 1.0), 0.011, dark)
    tube((-0.36, 0, 0.95), (-0.13, 0, 0.96), 0.045, dark)
    for o in parts:
        o.select_set(True)
    bpy.context.view_layer.objects.active = parts[0]
    bpy.ops.object.join()
    bike = bpy.context.object
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    bike.location, bike.rotation_euler, bike["ground"] = (x, y, 0.0), (0.12, 0, turn), "prop"
    bpy.ops.object.select_all(action="DESELECT")
    return bike


def bench(x, y, turn=0.0):
    c, s = math.cos(turn), math.sin(turn)
    for k in range(4):
        d = (k - 1.5) * 0.12
        box("prop bench", (2.1, 0.105, 0.045), (x - s * d, y + c * d, 0.45), materials.larch(silver=0.6, board=5.0, upright=False), turn)
    for e in (-0.8, 0.8):
        box("prop bench leg", (0.12, 0.44, 0.43), (x + c * e, y + s * e, 0.215), materials.concrete("screed"), turn)


def hedge(rng, x0, y0, x1, y1, height=1.7):
    """A clipped hornbeam hedge, already turning."""
    count = max(1, round(math.hypot(x1 - x0, y1 - y0) / 1.5))
    turn = math.atan2(y1 - y0, x1 - x0)
    kinds = []
    for i in range(3):
        verts, faces = trees.clipped(20 + i, 1.7, 0.8, height, 7500, 0.05)
        mesh = bpy.data.meshes.new(f"hedge {i}")
        mesh.from_pydata(verts, [], faces)
        mesh.materials.append(materials.leaf(("linden", "green", "linden")[i]))
        kinds.append([mesh, []])
    for k in range(count):
        t = (k + 0.5) / count
        rng.choices(kinds, (5, 1, 3))[0][1].append((x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, 0.0, turn + rng.choice((0, math.pi)), rng.uniform(0.97, 1.03)))
    for mesh, spots in kinds:
        if spots:
            scatter("plant hedge", mesh, spots)


def planters(facts, lib, rng):
    """Grasses in the planters the model has on its terraces and at the door."""
    for element in (facts or {}).get("elements", []):
        if " Planter " in element["name"] and element.get("bounds"):
            (x0, y0, _), (x1, y1, top) = element["bounds"]["min"], element["bounds"]["max"]
            plant(lib, rng, x0 + 0.1, x1 - 0.1, y0 + 0.1, y1 - 0.1, top - 0.06, 11, 0.9)


def build(facts=None, seed=11):
    rng = random.Random(seed)
    make = {"grass": materials.grass, "gravel": lambda: materials.gravel("court"), "paving": materials.paving}
    for i, (kind, x0, x1, y0, y1, z) in enumerate(GROUND):
        slab(f"{kind} {i}", x0, x1, y0, y1, z, make[kind](), 1)
    lib = _library()
    for i, (x0, x1, y0, y1) in enumerate(BEDS):
        slab(f"soil {i}", x0, x1, y0, y1, 0.05, materials.soil())
        for a, b, w, d in (((x0 + x1) / 2, y0, x1 - x0 + 0.02, 0.01), ((x0 + x1) / 2, y1, x1 - x0 + 0.02, 0.01), (x0, (y0 + y1) / 2, 0.01, y1 - y0), (x1, (y0 + y1) / 2, 0.01, y1 - y0)):
            box("edge steel", (w, d, 0.14), (a, b, 0.03), materials.steel("graphite"))
        plant(lib, rng, x0 + 0.15, x1 - 0.15, y0 + 0.15, y1 - 0.15, 0.05)
    for x, y, s, height, stems in TREES:
        tree = trees.Tree(s, height, stems, density=1.0, open_crown=0.22)
        for part in tree.objects(f"tree {s}", materials.bark("birch"), materials.bark("grey"), materials.leaf("plane")):
            part.location = (x, y, 0.03)
            part["ground"] = "tree"
            bpy.context.collection.objects.link(part)
    for x0, x1, y0, y1 in LAWNS:
        lawn(rng, x0, x1, y0, y1, [(-17, 19, -17.5, 9.5)] + FLOWERS)
    for x0, x1, y0, y1 in FLOWERS:
        slab("soil flowers", x0, x1, y0, y1, 0.0, materials.soil())
        spots = [(rng.uniform(x0, x1), rng.uniform(y0, y1), 0.0, rng.uniform(0, 6.28), rng.uniform(0.7, 1.1)) for _ in range(int((x1 - x0) * (y1 - y0) * 9))]
        verts, faces = trees.shrub(77, 0.4, 420, 0.035)
        for tone, part in (("green", spots), ("gold", spots[::2])):
            mesh = bpy.data.meshes.new(f"marigold {tone}")
            mesh.from_pydata([(x, y, z + (0.09 if tone == "gold" else 0)) for x, y, z in verts], [], faces)
            mesh.materials.append(materials.leaf(tone))
            scatter(f"plant marigold {tone}", mesh, part)
    leaflets(rng)
    clover(rng)
    for run in HEDGES:
        hedge(rng, *run)
    planters(facts, lib, rng)
    bench(0.6, -10.35)
    bench(29.7, -22.5, math.pi / 2)
    building_shore.quay(box, _add)
    for (x, y), turn in zip(TABLES, (1.35, 1.75, 1.5)):
        _add("prop table", polyhaven_model("outdoor_table_chair_set_01"), None, (x, y, 0.02), turn)
    bicycle(12.1, -7.35, 0.06, "red")
    bicycle(11.2, -7.3, 0.1, "white")
    return lib, rng
