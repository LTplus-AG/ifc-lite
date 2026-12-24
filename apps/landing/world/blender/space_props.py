# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""What makes the corner room somebody's workroom: table, card model, drawings, chairs, lamp, books, plant, coat."""
import math
import os
import random

import bpy
from mathutils import Matrix, Vector

import space_cloth
from space_kit import Part, flat, load_model, picture, textured

FLOOR = 6.8008
TABLE = {"x": (7.15, 9.15), "y": (-4.12, -3.17), "top": FLOOR + 0.742, "thick": 0.030}


def _table():
    wood = textured("BirchTop", "oak_veneer_04", 0.6, (0.3, 0.62), (0.90, 0.80, 0.66))
    edge = flat("PlyEdge", (0.50, 0.36, 0.22), 0.6)
    steel = flat("TrestleBlack", (0.022, 0.022, 0.023), 0.42)
    (x0, x1), (y0, y1), top, t = TABLE["x"], TABLE["y"], TABLE["top"], TABLE["thick"]
    part = Part("TableTop", wood, "oak")
    part.box(x0, x1, y0, y1, top - t, top, bevel=0.0018, axis=0)
    board = part.done()
    board.data.materials.append(edge)
    for p in board.data.polygons:
        p.material_index = 1 if abs(p.normal.z) < 0.4 else 0
    legs = Part("Trestles", steel)
    for x in (x0 + 0.38, x1 - 0.38):
        for s in (-1, 1):
            for y, lean in ((y0 + 0.10, -1), (y1 - 0.10, 1)):
                legs.tube([(x + s * 0.035, y, top - t - 0.004), (x + s * 0.235, y + lean * 0.02, FLOOR + 0.008)], 0.011, 10)
            legs.tube([(x + s * 0.19, y0 + 0.11, FLOOR + 0.17), (x + s * 0.19, y1 - 0.11, FLOOR + 0.17)], 0.008, 8)
        legs.box(x - 0.05, x + 0.05, y0 + 0.06, y1 - 0.06, top - t - 0.022, top - t - 0.0005, bevel=0.002)
    return [board, legs.done()]


def _sheet(name, file, x, y, turn, w=0.841, h=0.594, z=0.0, curl=0.0, seed=1):
    """A sheet of paper lying at least 2 mm over the table, `z` more over another sheet, so that a page 6 m away can tell
    them apart; `curl` lifts its far edge where it was rolled."""
    rng = random.Random(seed)
    part = Part(name, picture(name, file, 0.62) if file else flat(name, (0.80, 0.79, 0.76), 0.7))
    nx, ny = 28, 12
    c, s = math.cos(math.radians(turn)), math.sin(math.radians(turn))
    waves = [(rng.uniform(2, 6), rng.uniform(0, 6), rng.uniform(0.2, 1)) for _ in range(4)]
    grid = []
    for j in range(ny + 1):
        row = []
        for i in range(nx + 1):
            u, v = i / nx, j / ny
            lift = 0.0006 * (1 + sum(a * math.sin(f * (u * 1.7 + v) + p) for f, p, a in waves) / sum(a for _, _, a in waves))
            end = max(0.0, abs(u - 0.5) * 2 - 0.80) / 0.20
            lift += curl * end ** 2 * (0.6 + 0.4 * v)
            px, py = (u - 0.5) * w - math.copysign(curl * 0.8 * end ** 2, u - 0.5), (v - 0.5) * h
            row.append(part.bm.verts.new((x + px * c - py * s, y + px * s + py * c, TABLE["top"] + 0.0022 + z + lift)))
        grid.append(row)
    for j in range(ny):
        for i in range(nx):
            f = part.bm.faces.new((grid[j][i], grid[j][i + 1], grid[j + 1][i + 1], grid[j + 1][i]))
            f.smooth = True
            for loop, (a, b) in zip(f.loops, ((i, j), (i + 1, j), (i + 1, j + 1), (i, j + 1))):
                loop[part.uv].uv = (a / nx, b / ny)
    made = part.done(None)
    if made.data.polygons[0].normal.z < 0:
        made.data.flip_normals()
    return made


def _card_model(x, y, turn, scale=1 / 50):
    """The building in white card at 1:50, taken from the same IFC elements, on a grey board with three trees."""
    import space_shell
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=space_shell.MODEL)
    keep, new = [], [o for o in bpy.data.objects if o not in before]
    for obj in new:
        node = obj if obj.get("expressId") else obj.parent
        kind, name = (node.get("type", ""), node.get("name", "")) if node else ("", "")
        ok = kind in ("IfcSlab", "IfcWall", "IfcColumn") or (kind == "IfcMember" and "Facade" in name) or (kind == "IfcCovering")
        if obj.type == "MESH" and ok and "Node" not in name and "landing" not in name:
            obj.data = obj.data.copy()
            obj.data.transform(obj.matrix_world)
            obj.parent = None
            obj.matrix_world.identity()
            keep.append(obj)
    bpy.ops.object.select_all(action="DESELECT")
    for obj in keep:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = keep[0]
    bpy.ops.object.join()
    model = bpy.context.object
    for obj in [o for o in bpy.data.objects if o not in before and o != model]:
        bpy.data.objects.remove(obj)
    place = Matrix.Translation((x, y, TABLE["top"] + 0.0225)) @ Matrix.Rotation(math.radians(turn), 4, "Z") @ Matrix.Scale(scale, 4)
    model.data.transform(place)
    model.data.materials.clear()
    model.data.materials.append(flat("WhiteCard", (0.87, 0.86, 0.835), 0.78))
    model.name = "CardModel"
    for key in list(model.keys()):
        del model[key]
    base = Part("ModelBase", flat("GreyBoard", (0.33, 0.325, 0.31), 0.85))
    around = Matrix.Translation((x, y, TABLE["top"])) @ Matrix.Rotation(math.radians(turn), 4, "Z")
    base.box(-0.34, 0.34, -0.215, 0.215, 0.0008, 0.0165, bevel=0.0008, matrix=around)
    base.box(-0.325, 0.30, -0.20, 0.185, 0.0165, 0.0195, bevel=0.0005, matrix=around)
    objects = [model, base.done()]
    twig, foam = flat("Wire", (0.10, 0.085, 0.07), 0.6), flat("Foam", (0.47, 0.455, 0.41), 0.95)
    rng = random.Random(4)
    for i, (tx, ty, h) in enumerate(((-0.30, -0.165, 0.15), (0.292, 0.12, 0.17), (0.305, -0.15, 0.12))):
        trunk, crown = Part(f"ModelTrunk{i}", twig), Part(f"ModelCrown{i}", foam)
        foot = around @ Vector((tx, ty, 0.019))
        trunk.tube([foot, foot + Vector((0.002, 0.001, h * 0.55))], 0.0014, 6)
        for _ in range(9):
            a, r = rng.uniform(0, 6.28), h * rng.uniform(0.05, 0.22)
            tip = foot + Vector((math.cos(a) * r, math.sin(a) * r, h * rng.uniform(0.55, 1)))
            trunk.tube([foot + Vector((0.002, 0.001, h * rng.uniform(0.3, 0.5))), tip], 0.0006, 4)
            size = h * rng.uniform(0.09, 0.15)
            crown.lathe([(0.0002, -size), (size * 0.7, -size * 0.7), (size, 0), (size * 0.7, size * 0.7), (0.0002, size)], tip, 7)
        objects += [trunk.done(None), crown.done(None)]
    return objects


def _books(x, y, z, count, seed, lying=True, turn=0.0):
    """Cloth-bound books without titles: a stack, or a row that leans at its end."""
    rng = random.Random(seed)
    tones = [(0.62, 0.60, 0.55), (0.16, 0.17, 0.18), (0.34, 0.12, 0.085), (0.12, 0.17, 0.20), (0.45, 0.37, 0.24), (0.72, 0.70, 0.66), (0.22, 0.23, 0.17), (0.055, 0.055, 0.06)]
    paper = flat("Pages", (0.74, 0.70, 0.61), 0.9)
    objects, run = [], 0.0
    for i in range(count):
        t, w, h = rng.uniform(0.013, 0.042), rng.uniform(0.17, 0.23), rng.uniform(0.235, 0.31)
        tone = tones[rng.randrange(len(tones))]
        cover = flat(f"Cloth{seed}-{i}", tone, 0.82)
        if lying:
            m = Matrix.Translation((x, y, z + run)) @ Matrix.Rotation(math.radians(turn + rng.uniform(-13, 13)), 4, "Z")
        else:
            lean = -0.20 if i == count - 1 else rng.uniform(-0.012, 0.012)
            m = (Matrix.Translation((x, y + run, z)) @ Matrix.Rotation(math.radians(turn), 4, "Z") @ Matrix.Rotation(lean, 4, "X")
                 @ Matrix(((0, 1, 0, 0), (0, 0, 1, 0), (1, 0, 0, h / 2), (0, 0, 0, 1))))
        part, pages = Part(f"Book{seed}-{i}", cover), Part(f"Pages{seed}-{i}", paper)
        part.box(-h / 2, h / 2, -w / 2 + 0.0028, w / 2, 0.0002, 0.0026, bevel=0.0006, matrix=m)
        part.box(-h / 2, h / 2, -w / 2 + 0.0028, w / 2, t - 0.0026, t, bevel=0.0006, matrix=m)
        part.box(-h / 2, h / 2, -w / 2, -w / 2 + 0.003, 0.0002, t, bevel=0.0008, matrix=m)
        pages.box(-h / 2 + 0.004, h / 2 - 0.004, -w / 2 + 0.003, w / 2 - 0.004, 0.0028, t - 0.0028, matrix=m)
        objects += [part.done(), pages.done()]
        run += t + (0.0004 if lying else 0.0012)
    return objects


def _tubes_and_bin():
    """A paper bin with rolled drawings beside the table."""
    card, wire = flat("Kraft", (0.42, 0.29, 0.17), 0.8), flat("BinBlack", (0.03, 0.03, 0.032), 0.5)
    white = flat("RollPaper", (0.78, 0.77, 0.73), 0.75)
    x, y = 9.52, -4.30
    part = Part("Bin", wire)
    part.lathe([(0.0005, 0.004), (0.118, 0.004), (0.142, 0.34), (0.146, 0.345), (0.139, 0.34), (0.115, 0.008), (0.0005, 0.008)], (x, y, FLOOR), 40)
    objects = [part.done()]
    rng = random.Random(9)
    for i in range(6):
        a = i * 1.1 + 0.4
        foot = Vector((x + math.cos(a) * 0.05, y + math.sin(a) * 0.05, FLOOR + 0.01))
        lean = Vector((math.cos(a) * 0.105, math.sin(a) * 0.105, 0.34)).normalized()
        length, r = rng.uniform(0.62, 0.95), rng.uniform(0.021, 0.036)
        side = lean.cross(Vector((0, 0, 1))).normalized()
        up = side.cross(lean).normalized()
        ring = [(math.cos(t) * r, math.sin(t) * r) for t in (math.tau * k / 24 for k in range(24))]
        roll = Part(f"Roll{i}", card if i in (1, 4) else white)
        hollow = [(p * 0.86, q * 0.86) for p, q in ring]
        roll.sweep(ring, [(foot, side, up), (foot + lean * length, side, up)], caps=False)
        roll.sweep(hollow, [(foot + lean * length, side, up), (foot + lean * (length - 0.25), side, up)], caps=False)
        outer = [(foot + lean * length) + side * p + up * q for p, q in ring]
        inner = [(foot + lean * length) + side * p + up * q for p, q in hollow]
        for k in range(24):
            n = (k + 1) % 24
            roll.bm.faces.new([roll.bm.verts.new(p) for p in (outer[k], outer[n], inner[n], inner[k])])
        objects.append(roll.done(None))
    return objects


def _shelf():
    """A low oak bench along the east glazing with books on it."""
    wood = textured("BenchOak", "oak_veneer_04", 0.6, (0.35, 0.7), (0.86, 0.72, 0.56))
    part = Part("Bench", wood, "oak")
    x0, x1, y0, y1 = 11.66, 11.99, -2.95, -0.95
    part.box(x0, x1, y0, y1, FLOOR + 0.40, FLOOR + 0.43, bevel=0.002, axis=1)
    part.box(x0 + 0.01, x1 - 0.01, y0 + 0.02, y1 - 0.02, FLOOR + 0.12, FLOOR + 0.142, bevel=0.0015, axis=1)
    for y in (y0 + 0.01, (y0 + y1) / 2, y1 - 0.035):
        part.box(x0 + 0.01, x1 - 0.01, y, y + 0.025, FLOOR, FLOOR + 0.40, bevel=0.0015, axis=2)
    objects = [part.done()]
    objects += _books(11.82, -2.90, FLOOR + 0.143, 15, 31, lying=False)
    objects += _books(11.82, -1.88, FLOOR + 0.143, 11, 47, lying=False)
    objects += _books(11.81, -2.60, FLOOR + 0.431, 4, 58, lying=True, turn=80)
    return objects


def _tabletop(folder):
    """The small things that say somebody just got up."""
    top = TABLE["top"] + 0.0006
    objects = [
        load_model(folder, "desk_lamp_arm_01", (8.93, -3.98, top - 0.02), 200),
        load_model(folder, "stationery_supplies", (7.72, -4.02, top + 0.003), 15),
        load_model(folder, "measuring_tape_01", (7.34, -3.40, top + 0.0065), 60),
    ]
    white, coffee = flat("Porcelain", (0.72, 0.71, 0.67), 0.18), flat("Coffee", (0.035, 0.014, 0.006), 0.06)
    cup = Part("Cup", white)
    cx, cy = 8.42, -3.30
    cup.lathe([(0.0004, 0.002), (0.024, 0.0005), (0.027, 0.006), (0.036, 0.055), (0.0385, 0.078), (0.0372, 0.0785), (0.0345, 0.055), (0.026, 0.009), (0.0004, 0.008)], (cx, cy, top + 0.001), 36)
    cup.tube([(cx + 0.036 + 0.017 * math.sin(t), cy, top + 0.043 + 0.020 * math.cos(t)) for t in (math.pi * k / 10 for k in range(11))], 0.0042, 8)
    objects.append(cup.done())
    drink = Part("Drink", coffee)
    drink.lathe([(0.0004, 0.0), (0.0352, 0.0)], (cx, cy, top + 0.058), 32)
    objects.append(drink.done())
    ruler = Part("ScaleRuler", flat("RulerSteel", (0.62, 0.62, 0.61), 0.3, 1.0))
    ruler.box(-0.15, 0.15, -0.013, 0.013, 0.0045, 0.0062, bevel=0.0003, matrix=Matrix.Translation((7.60, -3.62, top + 0.005)) @ Matrix.Rotation(math.radians(-24), 4, "Z"))
    objects.append(ruler.done())
    cord = Part("LampCord", flat("Cord", (0.02, 0.02, 0.02), 0.6))
    path = [(9.10, -4.10, top + 0.004), (9.17, -4.13, top - 0.05), (9.18, -4.14, 7.15), (9.16, -4.16, 6.84), (9.25, -4.32, FLOOR + 0.004), (9.05, -4.52, FLOOR + 0.004),
            (9.30, -4.66, FLOOR + 0.004), (9.62, -4.62, FLOOR + 0.004), (9.74, -4.72, FLOOR + 0.004)]
    from node_steel import bend
    cord.tube(bend(path, 10), 0.0032, 8)
    objects.append(cord.done())
    return objects


def _repaint(obj, tint, saturation=1.0):
    """Retones an imported model's base colour."""
    for slot in obj.material_slots:
        tree = slot.material.node_tree
        bsdf = next((n for n in tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
        if not bsdf or not bsdf.inputs["Base Color"].links:
            continue
        source = bsdf.inputs["Base Color"].links[0].from_socket
        hue = tree.nodes.new("ShaderNodeHueSaturation")
        hue.inputs["Saturation"].default_value = saturation
        mul = tree.nodes.new("ShaderNodeVectorMath")
        mul.operation = "MULTIPLY"
        mul.inputs[1].default_value = tint
        tree.links.new(source, hue.inputs["Color"])
        tree.links.new(hue.outputs[0], mul.inputs[0])
        tree.links.new(mul.outputs[0], bsdf.inputs["Base Color"])


def build(work):
    folder = os.path.join(work, "models")
    objects = _table() + _shelf() + _tubes_and_bin() + _tabletop(folder)
    objects += _card_model(8.32, -3.72, 9)
    objects += [
        _sheet("SheetSection", "sheet-section.jpg", 7.66, -3.74, 6, curl=0.0, seed=2),
        _sheet("SheetPlan", "sheet-plan.jpg", 7.52, -3.52, -7, z=0.0036, w=0.594, h=0.420, curl=0.028, seed=3),
        _sheet("SheetDetail", "sheet-detail.jpg", 8.80, -3.52, 17, w=0.594, h=0.420, seed=5),
    ]
    objects.append(load_model(folder, "modern_arm_chair_01", (8.74, -2.58, FLOOR), 201))
    stool = load_model(folder, "metal_stool_02", (7.60, -2.66, FLOOR), 25)
    pot = load_model(folder, "planter_pot_clay", (11.55, -0.52, FLOOR), 0, 1.0) if os.path.isdir(os.path.join(folder, "planter_pot_clay")) else None
    plant = load_model(folder, "potted_plant_02", (11.42, -0.55, FLOOR), 40, 1.25)
    objects += [o for o in (stool, pot, plant) if o]
    objects += _books(10.98, -2.62, FLOOR, 5, 71, lying=True, turn=30)
    objects += space_cloth.coat(work)
    lamp = next(o for o in objects if o.name.startswith("desk_lamp"))
    # Black, so the sprinkler pipe stays the only red in the room.
    _repaint(lamp, (0.10, 0.10, 0.105), 0.0)
    for obj in objects:
        obj["group"] = obj.get("group", "props")
    return objects
