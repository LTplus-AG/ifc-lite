# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""Stop 4, the corner room: space.py WORK_DIR MODE [...]

    look [scale] [samples]    a quick frame at the rest pose: out/space-look.png
    plate [samples]           the rest pose at 2560 x 1440: out/space-plate.png
    prepare [scale]           culled and unwrapped geometry: out/space-stage.blend, space-raw.glb, space-bake.json
    bake [samples]            light on every surface, room probe: out/space-*.exr; run again to go on after a time limit
`space_pack.py` turns out/ into public/world/space/.
"""
import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bpy  # noqa: E402
from mathutils import Vector  # noqa: E402

import lib  # noqa: E402
import space_bake as bake  # noqa: E402
import space_scene  # noqa: E402

# Atlas size in pixels and faces allowed per imported model.
ATLAS = {"floor": (3584, 2002), "shell": (2048, 2048), "frames": (2048, 2048), "outside": (1536, 1536), "steel": (3072, 3072), "services": (1536, 1536), "props": (3072, 3072)}
BUDGET = {"desk_lamp_arm_01": 2600, "potted_plant_02": 6000, "Coat": 3600, "CardModel": 7000, "modern_arm_chair_01": 3000, "Duct branch": 1100, "metal_stool_02": 2000,
          "stationery_supplies": 1000, "measuring_tape_01": 500}
# Closed solids with sound normals: the page draws their front only, so from above one looks into the room.
SOLID = ("shell", "outside")


def in_room(p):
    return p.x > 3.22 and p.y < 0.03 and p.z < 9.93


def nowhere(p):
    """Doors stand behind the camera at rest and in its way before that."""
    return False


def under_roof(p):
    return p.z < 10.0


def look(out, cam, scale, samples):
    lib.plate(os.path.join(out, "space-look.png"), cam, int(2560 * scale), int(1440 * scale), samples)


def dice(obj, step):
    """Cuts large faces on a grid, so culling can drop the hidden part of a slab."""
    import bmesh
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    for axis in range(3):
        normal = Vector([1 if i == axis else 0 for i in range(3)])
        low, high = min(v.co[axis] for v in bm.verts), max(v.co[axis] for v in bm.verts)
        for i in range(1, int((high - low) / step) + 1):
            bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], plane_co=normal * (low + i * step), plane_no=normal)
    bm.to_mesh(obj.data)
    bm.free()


def groups(work, objects, ceiling):
    """Culls, joins and unwraps everything that carries baked light."""
    with open(os.path.join(work, "eyes-space.json"), encoding="utf8") as f:
        eyes = [Vector(e) for e in json.load(f)]
    solid = [o for o in objects if o.get("group") != "glass"]
    for obj in solid:
        bake.realise(obj)
        for name, faces in BUDGET.items():
            if name in obj.name:
                bake.decimate(obj, faces, name == "CardModel")
        if obj.get("group") == "shell":
            dice(obj, 0.65)
    # From above the room is open: the page does not draw the far side of the ceiling and the walls.
    tree = bake.tree_of([o for o in solid if o not in ceiling])
    kept = {}
    start = time.time()
    for obj in solid:
        before, after = (1, 1) if obj["group"] == "floor" else bake.cull(obj, tree, eyes, obj["group"] in SOLID, under_roof if obj["group"] == "outside" else nowhere if obj.get("type") == "IfcDoor" else in_room)
        if after:
            kept.setdefault(obj["group"], []).append(obj)
        else:
            bpy.data.objects.remove(obj)
            continue
        if before > 3000:
            print(f"[space] {obj.name}: {before} -> {after}")
    print(f"[space] culled in {time.time() - start:.0f}s")
    left = {}
    for obj in bake.uncover([o for group in kept.values() for o in group]):
        left.setdefault(obj["group"], []).append(obj)
    return left, eyes


def prepare(work, out, scene, cam, objects, scale):
    # The culled copies carry the bake, their ghosts complete the room for the light, the originals step aside.
    ceiling = [o for o in objects if o.get("group") == "shell"]
    copies = []
    for obj in objects:
        twin = obj.copy()
        twin.data = obj.data.copy()
        bpy.context.collection.objects.link(twin)
        twin["group"] = obj["group"]
        copies.append(twin)
        twin.name = obj.name + "~"
    skip = [c for c, o in zip(copies, objects) if o in ceiling]
    glass = next(c for c in copies if c["group"] == "glass")
    kept, eyes = groups(work, copies, skip)
    ids, made, report = {0: 0}, [], {"groups": {}}
    for name, size in ATLAS.items():
        if name not in kept:
            continue
        obj = bake.merge(name, kept[name], ids)
        px = (int(size[0] * scale), int(size[1] * scale))
        if name == "floor":
            layer = obj.data.uv_layers.new(name="Lightmap")
            for loop in obj.data.loops:
                p = obj.data.vertices[loop.vertex_index].co
                layer.data[loop.index].uv = ((p.x - 3.25) / 8.95, (p.y + 5.0) / 5.0)
        else:
            bake.unwrap(obj, eyes, px, power=1.35 if name == "steel" else 1.0)
        made.append(obj)
        report["groups"][name] = {"size": px, "faces": len(obj.data.polygons)}
    for obj in objects:
        bpy.data.objects.remove(obj)
    report["parts"] = [k for k, _ in sorted(ids.items(), key=lambda kv: kv[1])]
    glass.name = "glass"
    scene.camera = cam
    bake.stage(out, "space", made, report, [glass])


def calm_panes():
    """The lake panes mirror the houses in the north-east, which the page's simpler reflection leaves out: a grid of windows would
    appear over the Alps when the still fades in. A dark sheet far out there, seen by reflections alone, keeps them out."""
    mesh = bpy.data.meshes.new("Calm")
    mesh.from_pydata([(80, 6, -20), (80, 400, -20), (80, 400, 160), (80, 6, 160)], [], [(0, 1, 2, 3)])
    dark = bpy.data.materials.new("Calm")
    dark.use_nodes = True
    dark.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (0, 0, 0, 1)
    dark.node_tree.nodes["Principled BSDF"].inputs["Specular IOR Level"].default_value = 0
    mesh.materials.append(dark)
    sheet = bpy.data.objects.new("Calm", mesh)
    bpy.context.scene.collection.objects.link(sheet)
    sheet.visible_camera = sheet.visible_diffuse = sheet.visible_transmission = sheet.visible_shadow = False


def main():
    work, mode, *rest = lib.args()
    out = os.path.join(work, "out")
    if mode == "bake":
        bake.light(work, "space", int(rest[0]) if rest else 512, [("probe", (7.6, -2.2, 8.0), (1024, 512), 256, lambda o: False)])
        return
    scene, objects = space_scene.build(work)
    cam = space_scene.camera()
    if mode == "look":
        look(out, cam, float(rest[0]) if rest else 0.5, int(rest[1]) if len(rest) > 1 else 128)
    elif mode == "plate":
        # The page has no balcony door (see groups), so the still does not show it either; its shadow stays, as in the bake.
        for obj in objects:
            if obj.get("type") == "IfcDoor":
                obj.visible_camera = False
        calm_panes()
        lib.plate(os.path.join(out, "space-plate.png"), cam, 2560, 1440, int(rest[0]) if rest else 1024)
    elif mode == "prepare":
        prepare(work, out, scene, cam, objects, float(rest[0]) if rest else 1.0)
    else:
        raise SystemExit(__doc__)


if __name__ == "__main__":
    main()
