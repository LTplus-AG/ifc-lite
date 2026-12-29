# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""The room itself, taken from the tessellated IFC model: slabs, walls, facade, balustrade, ducts, lights.

Every element keeps its IFC attributes as object properties. The connection steel is left out (node_steel.py models it),
insulating glass becomes one reflecting sheet per lite, and the aluminium frames get their larch lining inside.
"""
import os

import bmesh
import bpy
from mathutils import Matrix, Vector

import materials
from space_kit import Part, flat, glass, textured

HERE = os.path.dirname(os.path.abspath(__file__))
MODEL = os.path.join(HERE, "..", "..", "public", "world", "model", "terrace.glb")
LOW, HIGH = Vector((2.2, -6.7, 6.3)), Vector((13.3, 1.4, 10.4))
INSET = 0.0006


def _overlaps(obj):
    pts = [obj.matrix_world @ Vector(c) for c in obj.bound_box]
    return all(max(p[i] for p in pts) > LOW[i] and min(p[i] for p in pts) < HIGH[i] for i in range(3))


def _clip(obj):
    """Cuts the long slabs and walls down to the room and its terrace."""
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    for i in range(3):
        for value, sign in ((LOW[i], -1), (HIGH[i], 1)):
            normal = Vector([sign if k == i else 0 for k in range(3)])
            point = Vector([value if k == i else 0 for k in range(3)])
            bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], plane_co=point, plane_no=normal, clear_outer=True)
    bm.to_mesh(obj.data)
    bm.free()


def _panes(obj, slot):
    """Takes the glass out of an element and returns one flat quad per lite, facing the room."""
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    glass_faces = [f for f in bm.faces if f.material_index == slot]
    spots = [obj.matrix_world @ v.co for f in glass_faces if f.calc_area() > 0.3 for v in f.verts]
    bmesh.ops.delete(bm, geom=glass_faces, context="FACES")
    bm.to_mesh(obj.data)
    bm.free()
    if not spots:
        return []
    thin = min(range(3), key=lambda i: max(p[i] for p in spots) - min(p[i] for p in spots))
    wide, levels, quads = 1 - thin, {}, []
    for p in spots:
        levels.setdefault(round(p[thin], 3), []).append(p)
    # Two faces per lite: keep the one towards the room (south wall: larger y, east wall: smaller x).
    order = sorted(levels, reverse=thin == 1)
    for value in order[::2]:
        a, b = min(p[wide] for p in levels[value]), max(p[wide] for p in levels[value])
        z0, z1 = min(p.z for p in levels[value]), max(p.z for p in levels[value])
        corners = [(a, z0), (b, z0), (b, z1), (a, z1)]
        value += 0.003 if thin == 0 else -0.003  # Away from the room, clear of the strip that joins the lites at their edge.
        quads.append([Vector((value, u, z)) if thin == 0 else Vector((u, value, z)) for u, z in (corners if thin == 1 else corners[::-1])])
    return quads


def _surfaces():
    dark = materials.aluminium("dark")
    galv = textured("Galvanised", "galv", 1.0, (0.1, 0.75), metallic=1.0)
    return {
        "Concrete fair-faced": materials.concrete("panel"), "Concrete precast": materials.concrete("panel", tone=1.12), "Concrete core": materials.concrete("panel", tone=0.92),
        "Aluminium anodised bronze": dark, "EPDM gasket": flat("Gasket", (0.012, 0.012, 0.012), 0.7), "Glass edge spacer": flat("Spacer", (0.03, 0.03, 0.032), 0.5),
        "Steel powder coated": materials.steel("graphite"), "Aluminium mill": materials.aluminium("natural"), "Steel galvanised": galv, "Larch cladding": materials.larch(),
    }


def _match(name, known):
    """Our surface for an IFC surface style; new styles fall back by the words in their name."""
    if name in known:
        return known[name]
    low = name.lower()
    for words, make in (
        (("plaster", "gypsum"), lambda: materials.plain(0.78, 0.765, 0.73, 0.85)), (("concrete",), lambda: known["Concrete fair-faced"]),
        (("duct", "galvan", "tray", "sheet"), lambda: known["Steel galvanised"]), (("sprinkler", "red"), lambda: flat("SprinklerRed", (0.36, 0.018, 0.014), 0.38)),
        (("copper", "brass"), lambda: flat("Brass", (0.62, 0.40, 0.18), 0.28, 1.0)), (("cable",), lambda: flat("Cable", (0.03, 0.03, 0.032), 0.55)),
        (("lamp", "light", "lumin"), lambda: flat("Diffuser", (0.85, 0.83, 0.78), 0.4)), (("alumin", "steel", "unit"), lambda: known["Aluminium mill"]),
        (("wood", "timber", "larch", "oak"), lambda: known["Larch cladding"]), (("linen", "fabric", "cloth"), lambda: materials.plain(0.62, 0.59, 0.53, 0.95)),
    ):
        if any(w in low for w in words):
            known[name] = make()
            return known[name]
    print(f"[shell] no surface for '{name}', using plain grey")
    known[name] = flat(name, (0.4, 0.4, 0.4), 0.6)
    return known[name]


def _group(obj, names):
    kind, name = obj.get("type", ""), obj.get("name", "")
    if obj.get("discipline") == "services":
        return "services"
    if kind == "IfcDoor":
        # With the walls: gone from outside, so the camera can come in through them.
        return "shell"
    if any("oncrete" in n or "laster" in n or "ypsum" in n for n in names):
        return "outside" if "Pier" in name else "shell"
    return "outside" if kind == "IfcRailing" else "frames"


def load():
    """Imports what the room shows. Returns [objects], with `group` set for the bake."""
    bpy.ops.import_scene.gltf(filepath=MODEL)
    known, kept, panes = _surfaces(), [], []
    for obj in list(bpy.context.selected_objects):
        if obj.type != "MESH":
            continue
        node = obj if obj.get("expressId") else obj.parent
        info = {k: node[k] for k in ("expressId", "type", "globalId", "name", "storey", "discipline") if node and k in node}
        name, storey = info.get("name", ""), info.get("storey", "")
        wanted = storey == "OG2" or name == "OG3 Slab" or (storey == "OG1" and "Railing" in name)
        if not wanted or not _overlaps(obj) or "OG2 Node" in name or " Space" in name or "Screen" in name and "OG1" in storey:
            bpy.data.objects.remove(obj)
            continue
        world = obj.matrix_world.copy()
        obj.parent = None
        obj.matrix_world = world
        for key, value in info.items():
            obj[key] = value
        obj.data = obj.data.copy()
        obj.data.transform(world)
        obj.matrix_world.identity()
        names = [s.material.name.split(".")[0] if s.material else "" for s in obj.material_slots]
        for i, n in enumerate(names):
            if n.lower().startswith("glass clear"):
                panes += [(info, quad) for quad in _panes(obj, i)]
        for slot, n in zip(obj.material_slots, names):
            slot.material = known["Glass edge spacer"] if n.lower().startswith("glass clear") else _match(n, known)
        _clip(obj)
        if not obj.data.polygons:
            bpy.data.objects.remove(obj)
            continue
        if name.startswith("OG2 Railing E"):
            obj.data.transform(Matrix.Translation((0, 0, -0.003)))  # Its rail runs into the south one at the corner, flush.
        obj["group"] = _group(obj, names)
        obj.name = f"ifc {info.get('expressId')} {name}"
        kept.append(obj)
    for obj in [o for o in bpy.data.objects if o.type == "EMPTY"]:
        bpy.data.objects.remove(obj)
    kept += _glass_sheets(panes)
    kept += _floor()
    kept += _lining()
    return kept


def _glass_sheets(panes):
    part = Part("Glass", glass())
    ids = part.bm.faces.layers.int.new("expressId")
    for info, quad in panes:
        f = part.bm.faces.new([part.bm.verts.new(p) for p in quad])
        f[ids] = info.get("expressId", 0)
    obj = part.done(None)
    obj["group"] = "glass"
    return [obj]


def _floor():
    """Oiled oak on the slab, 15 mm, with a dark slot heater along both glazed sides."""
    oak = textured("OakFloor", "floor", 0.9, (0.18, 0.62), (1.08, 1.03, 0.98))
    part = Part("Floor", oak, "floor")
    x0, x1, y0, y1, z = 3.25, 12.2, -5.0, 0.0, 6.8
    top = part.bm.faces.new([part.bm.verts.new((x, y, z + INSET * 4)) for x, y in ((x0, y0), (x1, y0), (x1, y1), (x0, y1))])
    part.bm.normal_update()
    for loop in top.loops:
        loop[part.uv].uv = (loop.vert.co.x / part.tile, loop.vert.co.y / part.tile)
    floor = part.done(None)
    floor["group"] = "floor"
    slot = Part("SlotHeater", flat("SlotHeater", (0.05, 0.047, 0.043), 0.42, 1.0))
    for a, b, along in ((x0 + 0.1, x1 - 0.30, "x"), (y0 + 0.30, y1 - 0.1, "y")):
        for i in range(9):
            o = 0.10 + i * 0.018
            box = (a, b, y0 + o, y0 + o + 0.009) if along == "x" else (x1 - o - 0.009, x1 - o, a, b)
            slot.box(*box, z + 0.003, z + 0.0085)
        rim = (a, b, y0 + 0.088, y0 + 0.27) if along == "x" else (x1 - 0.27, x1 - 0.088, a, b)
        slot.box(*rim, z, z + 0.0055)
    heater = slot.done()
    heater["group"] = "frames"
    return [floor, heater]


def _lining(bevel=0.0025):
    """Planed larch over the inner face of the aluminium frame, as in a timber-aluminium window."""
    wood = textured("Larch", "larch", 0.8, (0.35, 0.8), (0.92, 0.93, 0.95))
    part = Part("LarchLining", wood, "larch")
    x0, x1, y0, y1, z0, z1 = 3.25, 12.2, -5.0, 0.0, 6.8, 9.9
    d, w, b = 0.034, 0.078, bevel
    for x in (3.29, 4.875, 6.5, 8.125, 9.75, 12.158):
        part.box(x - w / 2, x + w / 2, y0 + INSET, y0 + d, z0 + 0.09, z1 - 0.105, bevel=b)
    part.box(x0, x1 - d, y0 + INSET, y0 + d + 0.004, z1 - 0.105, z1 - INSET, bevel=b)
    part.box(x0, x1 - d, y0 + INSET, y0 + 0.086, z0 + 0.003, z0 + 0.09, bevel=b)
    for y in (-4.958, -3.25, -1.625, -0.042):
        part.box(x1 - d, x1 - INSET, max(y - w / 2, y0 + d), y + w / 2, z0 + 0.09, z1 - 0.105, bevel=b)
    part.box(x1 - d - 0.004, x1 - INSET, y0 + d, y1, z1 - 0.105, z1 - INSET, bevel=b)
    part.box(x1 - 0.086, x1 - INSET, y0 + 0.086, y1, z0 + 0.003, z0 + 0.09, bevel=b)
    lining = part.done()
    lining["group"] = "frames"
    return [lining]
