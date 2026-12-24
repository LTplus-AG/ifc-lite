# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""Turns the full scene into what the page draws: only faces a visitor can ever see, merged into three meshes.

shell   large surfaces, light and colour baked into one atlas
trim    slender parts (frames, railings, pipes), light and colour baked per vertex
panes   one quad per glass pane, shaded live

Every vertex keeps `_ELEMENT` (index into the element table, 0 for things without an IFC identity) and `_PART`
(0 below the section plane, 1..4 for what lifts away: rest of the storey, the next two, the roof).
Faces nobody sees stay in the scene as `rest`: they still block and bounce light.
"""
import json
import os

import bmesh
import bpy
from mathutils import Vector

import coplanar
from materials import poche

with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "anchors.json"), encoding="utf8") as _f:
    # Ten millimetres above the doors: their frames and the lintels over them end on 9.00.
    CUT = json.load(_f)["building"]["section"]
SLENDER = ("aluminium", "steel", "plain-0.01", "plain-0.025", "plain-0.085", "plain-0.05", "plain-0.03", "plain-0.45", "lit",
           # Things of many small faces would only leave gaps in the atlas; section red is one flat tone.
           "potted_plant", "mid_century", "modern_", "outdoor_", "poche")
SHEER = ("voile",)


def finish_of(material):
    name = material.name if material else ""
    if name.startswith("room "):  # building_room.py
        return name.split()[1]
    if name.startswith("glass"):
        return "panes"
    return "trim" if name.startswith(SLENDER) else "shell"


def part_of(storey, z):
    if storey == "OG2":
        return 0 if z < CUT else 1
    return {"OG3": 2, "OG4": 3, "Roof": 4}.get(storey, 0)


def _pictured(obj):
    return obj.get("fitout") == "room"


def gather(objects, elements, cut=True):
    """All faces of `objects` in one bmesh, world space, split at the section plane, tagged with element and part.
    Only the corner room brings the UVs of its pictures along; everything else has its colour from where it is."""
    depsgraph = bpy.context.evaluated_depsgraph_get()
    whole = bmesh.new()
    materials, index = [], {}
    e_layer, p_layer = whole.faces.layers.int.new("element"), whole.faces.layers.int.new("part")
    whole.faces.layers.int.new("both")  # Set by seen.py: a sheet that shows from either side.
    uv_layer = whole.loops.layers.uv.new("UVMap") if any(_pictured(o) for o in objects) else None
    for obj in objects:
        mesh = obj.evaluated_get(depsgraph).to_mesh()
        if not mesh.polygons:
            continue
        bm = bmesh.new()
        bm.from_mesh(mesh)
        bm.transform(obj.matrix_world)
        bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=2e-5)
        if not bm.faces:
            bm.free()
            obj.to_mesh_clear()
            continue
        if obj.matrix_world.determinant() < 0:
            bmesh.ops.reverse_faces(bm, faces=bm.faces)
        storey = obj.get("storey", "")
        zs = [v.co.z for v in bm.verts]
        if cut and storey == "OG2" and min(zs) < CUT - 1e-4 and max(zs) > CUT + 1e-4:
            bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], plane_co=(0, 0, CUT), plane_no=(0, 0, 1), dist=1e-5)
        slots = []
        for slot in obj.material_slots:
            key = slot.material.name if slot.material else ""
            if key not in index:
                index[key] = len(materials)
                materials.append(slot.material)
            slots.append(index[key])
        element = elements.get(obj.get("globalId", ""), 0)
        verts = [whole.verts.new(v.co) for v in bm.verts]
        bm.verts.index_update()
        for f in bm.faces:
            try:
                face = whole.faces.new([verts[v.index] for v in f.verts])
            except ValueError:  # With fewer corners two sides of a leaf can become one.
                continue
            face.material_index = slots[min(f.material_index, len(slots) - 1)] if slots else 0
            face.smooth = f.smooth
            if _pictured(obj) and bm.loops.layers.uv.active:
                for to, source in zip(face.loops, f.loops):
                    to[uv_layer].uv = source[bm.loops.layers.uv.active].uv
            face[e_layer] = element
            face[p_layer] = part_of(storey, f.calc_center_median().z)
        bm.free()
        obj.to_mesh_clear()
    whole.normal_update()
    return whole, materials


def caps(objects, elements):
    """The cut faces: every solid of OG2 the plane passes through, closed at the plane."""
    out, layer = bmesh.new(), None
    layer, part = out.faces.layers.int.new("element"), out.faces.layers.int.new("part")
    for obj in objects:
        if obj.get("storey") != "OG2" or not obj.material_slots:
            continue
        if any(s.material and s.material.name.startswith(("glass",) + SHEER) for s in obj.material_slots) and len(obj.material_slots) == 1:
            continue
        bm = bmesh.new()
        bm.from_mesh(obj.data)
        bm.transform(obj.matrix_world)
        glazed = {i for i, s in enumerate(obj.material_slots) if s.material and s.material.name.startswith("glass")}
        bmesh.ops.delete(bm, geom=[f for f in bm.faces if f.material_index in glazed], context="FACES")
        bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=2e-5)
        zs = [v.co.z for v in bm.verts]
        if not zs or min(zs) >= CUT or max(zs) <= CUT:
            bm.free()
            continue
        cut = bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], plane_co=(0, 0, CUT), plane_no=(0, 0, 1), dist=1e-5)
        edges = [e for e in cut["geom_cut"] if isinstance(e, bmesh.types.BMEdge)]
        made = bmesh.ops.triangle_fill(bm, edges=edges, use_beauty=True, use_dissolve=False)["geom"] if edges else []
        for f in made:
            if not isinstance(f, bmesh.types.BMFace):
                continue
            face = out.faces.new([out.verts.new((v.co.x, v.co.y, CUT)) for v in f.verts])
            face.normal_update()
            if face.normal.z < 0:
                face.normal_flip()
            face[layer], face[part] = elements.get(obj.get("globalId", ""), 0), 0
        bm.free()
    return out


def close(whole, mats, objects, elements):
    """Adds the cut faces to a gathered house, in the red of a section."""
    red = caps(objects, elements)
    mats.append(poche())
    e_layer, p_layer = whole.faces.layers.int["element"], whole.faces.layers.int["part"]
    e_red = red.faces.layers.int["element"]
    for f in red.faces:
        face = whole.faces.new([whole.verts.new(v.co) for v in f.verts])
        face.material_index, face[e_layer], face[p_layer] = len(mats) - 1, f[e_red], 0
    whole.normal_update()
    whole.faces.index_update()
    print(f"[parts] {len(red.faces)} cap faces")


def settle(whole, mats, seen):
    """No two visible faces may share a plane; the red of a section never moves. Returns the faces to keep.
    The leaves of the potted plants are cards cut out by a picture that does not come along: without it they are black."""
    names = [m.name if m else "none" for m in mats]
    whole.faces.ensure_lookup_table()
    seen = {i for i in seen if names[whole.faces[i].material_index].startswith("room ") or "leaves" not in names[whole.faces[i].material_index]}
    return seen - coplanar.part_ways(whole, seen, lambda f: names[f.material_index].startswith("poche"), lambda f: names[f.material_index])


def tidy(value):
    """A property as a label shows it: 1.44, not 1.4399999999999997."""
    whole, dot, digits = value.partition(".")
    return f"{float(value):.3f}".rstrip("0").rstrip(".") if dot and len(digits) > 6 and (whole.lstrip("-") + digits).isdigit() else value


def renumber(bm, seen, facts):
    """Keeps only the elements that show. Returns their facts in the order `_ELEMENT` now counts them, from 1."""
    layer = bm.faces.layers.int["element"]
    bm.faces.ensure_lookup_table()
    used = sorted({bm.faces[i][layer] for i in seen} - {0})
    place = {old: n + 1 for n, old in enumerate(used)}
    for f in bm.faces:
        f[layer] = place.get(f[layer], 0)
    rows = [facts["elements"][old - 1] for old in used]
    keep = ("expressId", "type", "name", "globalId", "properties")
    for row in rows:
        for fact in row.get("properties", []):
            fact["value"] = tidy(fact["value"])
    return [{k: row[k] for k in keep if k in row} for row in rows]


def shorten(obj, longest=0.8):
    """Cuts long thin faces so light baked at the vertices can change along them."""
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    for _ in range(3):
        long = [e for e in bm.edges if e.calc_length() > longest]
        if not long:
            break
        bmesh.ops.subdivide_edges(bm, edges=long, cuts=1)
    bmesh.ops.triangulate(bm, faces=[f for f in bm.faces if len(f.verts) > 4])
    # Each side of an edge keeps its own light.
    bmesh.ops.split_edges(bm, edges=[e for e in bm.edges if len(e.link_faces) == 2 and e.calc_face_angle(0) > 0.6])
    bm.to_mesh(obj.data)
    bm.free()


def pull(bm, materials, keep, name):
    """A new object with the faces `keep(face)` accepts, carrying _ELEMENT, _PART, _BOTH and the UVs there are."""
    e_layer, p_layer, b_layer = (bm.faces.layers.int[k] for k in ("element", "part", "both"))
    out, copies = bmesh.new(), {}
    used, faces = {}, []
    bm.verts.index_update()
    uv = bm.loops.layers.uv.active
    from_uv, to_uv = (uv, out.loops.layers.uv.new("UVMap")) if uv else (None, None)
    for f in bm.faces:
        if not keep(f):
            continue
        corner = [copies.get((v.index, f[e_layer], f[p_layer])) or copies.setdefault((v.index, f[e_layer], f[p_layer]), out.verts.new(v.co)) for v in f.verts]
        try:
            face = out.faces.new(corner)
        except ValueError:  # The model lists the same face twice.
            continue
        face.smooth = f.smooth
        if uv:
            for to, source in zip(face.loops, f.loops):
                to[to_uv].uv = source[from_uv].uv
        face.material_index = used.setdefault(f.material_index, len(used))
        faces.append((f[e_layer], f[p_layer], f[b_layer]))
    mesh = bpy.data.meshes.new(name)
    element, part, both = {}, {}, {}
    for face, (e, p, b) in zip(out.faces, faces):
        for v in face.verts:
            element[v], part[v], both[v] = e, p, max(b, both.get(v, 0))
    # Flat ones stay flat: at a corner they share with a sliver that faces away, the renderer would turn the whole terrace from the sun.
    out.normal_update()
    curved = [any(0.01 < e.calc_face_angle(0) < 0.6 for e in f.edges if len(e.link_faces) == 2) for f in out.faces]
    out.verts.index_update()
    order = list(out.verts)
    out.to_mesh(mesh)
    for label, table in (("_ELEMENT", element), ("_PART", part), ("_BOTH", both)):
        attribute = mesh.attributes.new(label, "FLOAT", "POINT")
        attribute.data.foreach_set("value", [float(table.get(v, 0)) for v in order])
    out.free()
    for old in used:
        mesh.materials.append(materials[old])
    mesh.set_sharp_from_angle(angle=0.6)  # Makes every face smooth, so it comes first.
    mesh.polygons.foreach_set("use_smooth", curved)
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    print(f"[parts] {name}: {len(mesh.polygons)} faces, {len(mesh.vertices)} vertices")
    return obj


def panes(bm, materials):
    """One quad for each glazed opening: the outer surface of the outer pane, whichever way it faces."""
    glass = {i for i, m in enumerate(materials) if m and m.name.startswith("glass")}
    e_layer, p_layer = bm.faces.layers.int["element"], bm.faces.layers.int["part"]
    left, found = {f for f in bm.faces if f.material_index in glass}, {}
    while left:
        stack, island = [left.pop()], []
        while stack:
            f = stack.pop()
            island.append(f)
            for e in f.edges:
                for g in e.link_faces:
                    if g in left:
                        left.remove(g)
                        stack.append(g)
        points = [v.co for f in island for v in f.verts]
        lo, hi = Vector(map(min, zip(*points))), Vector(map(max, zip(*points)))
        size = hi - lo
        axis = min(range(3), key=lambda k: size[k])
        if axis == 2 or max(size) < 0.2:
            continue
        across = 1 - axis
        middle = (lo + hi) / 2
        key = (axis, round(middle[across], 1), round(middle.z, 1), round(middle[axis] * 2))
        outward = 1 if middle[axis] > 0 else -1
        face = hi[axis] if outward > 0 else lo[axis]
        known = found.get(key)
        if not known or face * outward > known[0] * outward:
            found[key] = (face, lo, hi, axis, across, outward, island[0][e_layer], island[0][p_layer])
    verts, faces, element, part, pane = [], [], [], [], []
    pieces = []
    for face, lo, hi, axis, across, outward, e, p in found.values():
        # A pane the section passes through leaves its upper half with the storey above.
        for bottom, top, own in ((lo.z, CUT, 0), (CUT, hi.z, 1)) if p < 2 and lo.z < CUT < hi.z - 0.001 else ((lo.z, hi.z, p),):
            pieces.append((face, lo[across], hi[across], bottom, top, axis, across, outward, e, own))
    for n, (face, left, right, bottom, top, axis, across, outward, e, p) in enumerate(pieces):
        k = len(verts)
        ring = [(left, bottom), (right, bottom), (right, top), (left, top)]
        if (axis == 0) != (outward > 0):
            ring.reverse()
        for u, z in ring:
            co = [0.0, 0.0, z]
            co[axis], co[across] = face, u
            verts.append(co)
            element.append(float(e))
            part.append(float(p))
            pane.append(float(n))
        faces.append((k, k + 1, k + 2, k + 3))
    mesh = bpy.data.meshes.new("panes")
    mesh.from_pydata(verts, [], faces)
    for label, values in (("_ELEMENT", element), ("_PART", part), ("_PANE", pane)):
        mesh.attributes.new(label, "FLOAT", "POINT").data.foreach_set("value", values)
    obj = bpy.data.objects.new("panes", mesh)
    bpy.context.scene.collection.objects.link(obj)
    print(f"[parts] panes: {len(faces)}")
    return obj
