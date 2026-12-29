# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""Bakes of stop 2 for the page: the house, its garden and surroundings, the world its glass mirrors, the hills."""
import json
import math
import os
import sys

import bpy
import bmesh
import numpy as np

import bakes
import building_context
import building_shore
import foliage
import lib
import parts
import route
import seen as seen_by

INSIDE = 0.4  # Texel density behind the glass, relative to the outside.
# Pictures of hills and sky: where from (None: the visitor at rest by the lake), degrees, width. As VIEWS in
# src/world/levels/building/backdrop.ts. Stop 3 looks east from the house itself, along streets that hide behind each
# other from the lake.
VIEWS = {
    "sky": dict(at=None, west=-68, east=112, bottom=-9, top=39, width=5120),
    "storey/sky": dict(at=(0.0, 0.0, 9.5), west=5, east=175, bottom=-13, top=39, width=4096),
}


def views_building(garden=False):
    """Everywhere the camera is while this level shows, with the state of the storeys (LIFT in levels/building/index.ts).
    The house rises from p 1.36, its open top under the red slab of levels/building/rise.ts; the garden follows at 1.74."""
    arriving = route.way(1.72, 1.97, 8) if garden else route.way(1.34, 1.97, 16)
    lift = lambda p: 0.0 if garden else min(1.0, max(0.0, (p["t"] - 0.1) / 0.6))
    return [(p, 0.0) for p in [*arriving, route.upright("building")]] + [(p, lift(p)) for p in route.way(2, 2.97, 14 if garden else 22)]


def rest_camera(stop):
    return _camera(stop, route.stops()[stop])


def upright(path, stop, width, samples):
    """The still for upright screens, four wide and five high, from where `upright` in src/world/journey.ts puts the visitor."""
    exr(path, _camera(stop, route.upright(stop)), width, width * 5 // 4, samples)


def _camera(stop, pose):
    return lib.orbit_camera(f"rest {stop}", pose["focus"], pose["azimuth"], pose["elevation"], pose["distance"], pose["fov"], near=0.3, far=6000)


def reopen(out, name):
    """Opens a scene of OUT_DIR. One made from an older stage.blend than the present one would bake the wrong light."""
    path, stage = (os.path.join(out, *f"{n}.blend".split("/")) for n in (name, "stage"))
    if name != "stage" and os.path.getmtime(path) < os.path.getmtime(stage):
        raise SystemExit(f"{name}.blend is older than stage.blend: make it again first")
    bpy.ops.wm.open_mainfile(filepath=path)
    bpy.context.scene.cycles.device = "GPU"


def house_objects():
    return [o for o in bpy.context.scene.objects if o.type == "MESH" and ("ifc_type" in o or "fitout" in o) and not o.hide_render]


def inside(centre, normal):
    """0..1 weight: rooms are dark and behind glass, the roof goes by quickly, so they get fewer texels."""
    if centre.z > 16.9 and normal.z > 0.7:
        return 0.6
    return INSIDE if abs(centre.y) < 4.93 and -12.1 < centre.x < 12.1 and centre.z < 16.9 else 1.0


def split_house(out, facts, looking=False):
    """Swaps the scene's house for shell, trim, panes and the unseen rest; `looking` only finds out what shows."""
    objects = house_objects()
    elements = {row["globalId"]: i + 1 for i, row in enumerate(facts["elements"])}
    whole, materials = parts.gather(objects, elements)
    parts.close(whole, materials, objects, elements)
    seen = seen_by.faces(whole, materials, views_building(), fresh(out, "seen.npz", looking))
    if looking:
        return None
    seen = parts.settle(whole, materials, seen)
    rows = parts.renumber(whole, seen, facts)
    with open(os.path.join(out, "facts.json"), "w", encoding="utf8") as f:
        json.dump(rows, f, ensure_ascii=False, separators=(",", ":"))
    finish = [parts.finish_of(m) for m in materials]
    panes = parts.panes(whole, materials)
    shell = parts.pull(whole, materials, lambda f: f.index in seen and finish[f.material_index] == "shell", "shell")
    trim = parts.pull(whole, materials, lambda f: f.index in seen and finish[f.material_index] == "trim", "trim")
    parts.pull(whole, materials, lambda f: f.index not in seen or finish[f.material_index] == "panes", "rest")
    for obj in objects:
        bpy.data.objects.remove(obj)
    parts.shorten(trim)
    panes.hide_render = True
    return shell, trim, panes


def fresh(out, name, again):
    """Path of what a visibility job found; an old one goes when the job runs again."""
    path = os.path.join(out, name)
    if os.path.exists(path) and (again or os.path.getmtime(path) < os.path.getmtime(os.path.join(out, "stage.blend"))):
        os.remove(path)
    return path


def above_ground(shell, low=-0.012, level=0.003):
    """Set back by a few millimetres, the slab round the house lay level with the ground and below a hidden twin at 0:
    black in the bake, flicker after."""
    up = {i for p in shell.data.polygons if p.normal.z > 0.99 and low < p.center.z < level for i in p.vertices}
    for i in up:
        shell.data.vertices[i].co.z = level
    print(f"[live] {len(up)} corners of the slab lifted clear of the ground")


def split(out, facts):
    """The house taken apart and unwrapped, kept as house.blend for `shell` and `trim`."""
    shell, _, _ = split_house(out, facts)
    above_ground(shell)
    bakes.atlas_uv(shell, inside)
    bpy.ops.wm.save_as_mainfile(filepath=os.path.join(out, "house.blend"), copy=True, compress=True)


def _apart(distance):
    """Pulls the storeys of house.blend straight up from each other, each part `distance` further than the one below."""
    for obj in [o for o in bpy.context.scene.objects if o.type == "MESH" and "_PART" in o.data.attributes]:
        mesh = obj.data
        at, part = np.empty(len(mesh.vertices) * 3, "f4"), np.empty(len(mesh.vertices), "f4")
        mesh.vertices.foreach_get("co", at)
        mesh.attributes["_PART"].data.foreach_get("value", part)
        at[2::3] += part * distance
        mesh.vertices.foreach_set("co", at)
        mesh.update()


def shell(out, size, samples):
    target, camera = os.path.join(out, "shell.exr"), rest_camera("building")
    bakes.to_atlas(bpy.data.objects["shell"], target, size, samples, camera)
    # What a storey hides by standing on it comes to light once it has left.
    _apart(30.0)
    parted = os.path.join(out, "shell-parted.exr")
    bakes.to_atlas(bpy.data.objects["shell"], parted, size // 2, max(8, samples // 2), camera)
    _apart(-30.0)
    bakes.mend_atlas(target, parted)


def trim(out, samples):
    objects = [bpy.data.objects[n] for n in ("shell", "trim", "panes")]
    bakes.mend_vertices(objects[1], samples, rest_camera("building"), _apart)
    for obj in objects:
        bakes.plain(obj)
    bakes.export(os.path.join(out, "house.glb"), objects)


# ---- the garden and what lies around it


def _camera_sees(only):
    """Hides everything from the camera that `only` rejects; it keeps casting its shadow."""
    for obj in bpy.context.scene.objects:
        if obj.type == "MESH":
            obj.visible_camera = bool(only(obj))


def _is_ground(obj):
    if obj.get("scatter"):
        return obj["scatter"] == "lawn"
    if "context" in obj:
        return obj["context"] in ("context-terrain", "context-lake")
    return obj.get("ground") in ("grass", "gravel", "paving", "soil", "edge", "fallen")


def _from_above(name, out, x0, x1, y0, y1, width, samples):
    data = bpy.data.cameras.new(name)
    data.type, data.ortho_scale, data.clip_end = "ORTHO", max(x1 - x0, y1 - y0), 900
    camera = bpy.data.objects.new(name, data)
    camera.location = ((x0 + x1) / 2, (y0 + y1) / 2, 400)
    bpy.context.scene.collection.objects.link(camera)
    exr(os.path.join(out, f"{name}.exr"), camera, width, round(width * (y1 - y0) / (x1 - x0)), samples)


def exr(path, camera, width, height, samples, clear=False):
    scene = bpy.context.scene
    keep = scene.render.film_transparent
    scene.render.film_transparent = clear
    scene.render.image_settings.file_format = "OPEN_EXR"
    scene.render.image_settings.color_mode = "RGBA" if clear else "RGB"
    scene.camera = camera
    scene.cycles.samples = samples
    scene.render.resolution_x, scene.render.resolution_y, scene.render.resolution_percentage = width, height, 100
    scene.render.filepath = path
    bpy.ops.render.render(write_still=True)
    scene.render.film_transparent = keep
    print(f"[live] {os.path.basename(path)} {width}x{height}")


NEAR, FAR = building_context.GARDEN, building_context.FAR


def flat(name, box, height=0.0, steps=1):
    x0, x1, y0, y1 = box
    n = steps
    verts = [(x0 + (x1 - x0) * i / n, y0 + (y1 - y0) * j / n, height) for j in range(n + 1) for i in range(n + 1)]
    faces = [(j * (n + 1) + i, j * (n + 1) + i + 1, (j + 1) * (n + 1) + i + 1, (j + 1) * (n + 1) + i) for j in range(n) for i in range(n)]
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts, [], faces)
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    return planar(obj, box)


def planar(obj, box):
    """UVs that match a picture from above."""
    x0, x1, y0, y1 = box
    layer = obj.data.uv_layers.get("Lightmap") or obj.data.uv_layers.new(name="Lightmap")
    for loop in obj.data.loops:
        p = obj.data.vertices[loop.vertex_index].co
        layer.data[loop.index].uv = ((p.x - x0) / (x1 - x0), (p.y - y0) / (y1 - y0))
    for other in [u for u in obj.data.uv_layers if u.name != "Lightmap"]:
        obj.data.uv_layers.remove(other)
    return obj


def copies(tag):
    """One new object of all that carries this tag, transforms applied."""
    made = []
    for source in [o for o in bpy.context.scene.objects if o.get("context") == tag]:
        obj = bpy.data.objects.new("copy", source.data.copy())
        obj.matrix_world = source.matrix_world
        bpy.context.scene.collection.objects.link(obj)
        made.append(obj)
    return foliage.join("copy", made)


def skirt(obj, depth=4.0):
    """Lets the edges of a piece of land hang down: where two pieces meet at different heights nothing shines through."""
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    made = bmesh.ops.extrude_edge_only(bm, edges=[e for e in bm.edges if e.is_boundary])["geom"]
    for v in made:
        if isinstance(v, bmesh.types.BMVert):
            v.co.z -= depth
    bm.to_mesh(obj.data)
    bm.free()


def terrain():
    """The survey's relief, thinned, with the lake as a level sheet."""
    obj = copies("context-terrain")
    bakes.solo(obj)
    for modifier, settings in (("WELD", dict(merge_threshold=0.05)), ("DECIMATE", dict(ratio=0.03))):
        for key, value in settings.items():
            setattr(obj.modifiers.new("thin", modifier), key, value)
        bpy.ops.object.modifier_apply(modifier="thin")
    for v in obj.data.vertices:
        v.co.z = max(v.co.z, building_context.LAKE)
    skirt(obj)
    obj.name = "far-land"
    return planar(obj, FAR)


def ground(out, width, samples, far=True):
    building_context.unveil()
    _camera_sees(_is_ground)
    _from_above("ground", out, *NEAR, width, samples)
    if far:
        _from_above("far-land", out, *FAR, width // 2, samples // 2)
    _camera_sees(lambda o: True)


def mirror(out, samples):
    """What the glass sees: everything but the house, from in front of its south-east corner."""
    # The plants on its terraces go with it.
    planted = [o for o in bpy.context.scene.objects if o.get("scatter") == "plant" and o.type == "MESH" and o.children and min(v.co.z for v in o.data.vertices) > 0.3]
    for obj in house_objects() + planted + [c for o in planted for c in o.children]:
        obj.visible_camera = False
    _panorama(os.path.join(out, "mirror.exr"), (3.0, -9.0, 8.0), 2048, 1024, (-180, 180, -90, 90), samples)
    for obj in house_objects() + planted + [c for o in planted for c in o.children]:
        obj.visible_camera = True


GLINT = dict(west=-75, east=30, bottom=0, top=36)  # src/world/levels/building/lake.ts


def reflection(out, samples):
    """What the lake shows the visitor at rest: the world as seen from their mirror image below the water."""
    lake = building_context.LAKE
    for obj in [o for o in bpy.context.scene.objects if o.type == "MESH"]:
        if obj.get("context") == "context-lake":
            obj.hide_render = True
        elif obj.get("ground") in ("edge", "prop") and min((obj.matrix_world @ v.co).z for v in obj.data.vertices) < lake:
            bakes.above(obj, lake)
    eye = rest_camera("building").location.copy()
    eye.z = 2 * lake - eye.z
    g, width = GLINT, 2560
    path, frame = os.path.join(out, "reflection.exr"), (g["west"], g["east"], g["bottom"], g["top"])
    _panorama(path, eye, width, round(width * (g["top"] - g["bottom"]) / (g["east"] - g["west"])), frame, samples)
    relief = np.load(os.path.join(out, "..", "..", "city", "outlook.npz"))
    building_shore.to_waterline(path, eye, frame, [(relief["close"], 102.4), (relief["round"], 409.6)])


def sky(out, samples=64):
    """Hills, far shore and sky without what the page draws itself, for stops 2 and 3. The land near by stays, bare: without
    it the hill would end in the air, and show its foundations from below wherever the page leaves a gap."""
    for obj in bpy.context.scene.objects:
        if obj.type == "MESH":
            obj.hide_render = obj.get("context") != "beyond" and not _is_ground(obj)
            if obj.name.startswith("terrain"):
                skirt(obj)
    for name, v in VIEWS.items():
        eye = v["at"] or rest_camera("building").location
        height = round(v["width"] * (v["top"] - v["bottom"]) / (v["east"] - v["west"]))
        _panorama(os.path.join(out, f"{name}.exr"), eye, v["width"], height, (v["west"], v["east"], v["bottom"], v["top"]), samples)


def _panorama(path, at, width, height, frame, samples):
    data = bpy.data.cameras.new("panorama")
    data.type, data.panorama_type = "PANO", "EQUIRECTANGULAR"
    west, east, bottom, top = (math.radians(v) for v in frame)
    data.longitude_min, data.longitude_max, data.latitude_min, data.latitude_max = west, east, bottom, top
    camera = bpy.data.objects.new("panorama", data)
    camera.location, camera.rotation_euler = at, (math.pi / 2, 0, 0)  # Looks north, upright.
    bpy.context.scene.collection.objects.link(camera)
    exr(path, camera, width, height, samples)


def sunlight(out, stop, samples):
    """The rest pose once whole and once with the sun's part alone: the life layer passes its cloud shadows over them."""
    sys.path.append(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "src", "world", "life", "bake"))
    import passes
    folder = os.path.join(out, "..", "..", "life")
    os.makedirs(folder, exist_ok=True)
    bpy.context.scene.camera = rest_camera(stop)
    passes.group("sun", [o for o in bpy.context.scene.objects if o.type == "LIGHT" and o.data.type == "SUN"])
    # Marks what the wind moves. By material, so stems stay still and instances need no care.
    for material in bpy.data.materials:
        material.pass_index = int(material.name.startswith("leaf") and "lawn" not in material.name)
    bpy.context.view_layer.use_pass_material_index = True
    parts = {"all": "Image", "sun": "Combined_sun", "leaves": "IndexMA"}
    passes.render(os.path.join(folder, stop), parts, 1280, 720, samples, ("all", "sun"))
