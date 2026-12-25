# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""Stop 6, `bolt`: room light, lightmaps, the GLB and the path-traced still of one M20 bolt.

    tools/blender.sh blender/bolt.py WORK_DIR STAGE[,STAGE...] [key=value ...]

WORK_DIR holds the maps from bolt_textures.py. Stages: room (what the bolt sees), env (the same from the page's
probe point), bake, glb, plate. Keys: samples, width, height, portrait=1 for the upright still, sun, room, name.
bolt_pack.py turns the results into the files under public/world/bolt.
"""
import json
import math
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import bpy  # noqa: E402
import numpy as np  # noqa: E402
from mathutils import Vector  # noqa: E402

import bolt_materials as mats  # noqa: E402
import bolt_scene as parts  # noqa: E402
import lib  # noqa: E402
import node_marks  # noqa: E402
import node_materials  # noqa: E402
import node_welds  # noqa: E402
from space_kit import TILE  # noqa: E402

PUBLIC = os.path.join(HERE, "..", "..", "public", "world")
argv = lib.args()
WORK, STAGES = argv[0], argv[1].split(",")
OPT = dict(a.split("=", 1) for a in argv[2:])
with open(os.path.join(HERE, "..", "anchors.json"), encoding="utf8") as f:
    ANCHORS = json.load(f)
ORIGIN = Vector(ANCHORS["bolt"]["position"])
TO_SUN = Vector(ANCHORS["sun"]["toSun"]).normalized()
# The slab above keeps the sun itself off the bolt. What reaches it is the sun thrown up by the lake, so it comes from
# the same side but from just below the horizon, softer and warmer.
TO_GLINT = Vector((-0.366, -0.785, -0.12)).normalized()
# What the camera looks at, cm: a little beside the bolt, so the text on the right keeps clear of it (journey.ts).
LOOK_AT = (0.29568, -0.35238, 0)
REST = dict(azimuth=-50, elevation=20, distance=11, fov=35)
# The still for upright screens (`portrait=1`): smaller and moved right and up, cm. journey.ts has the same.
UPRIGHT = dict(scale=0.68, right=0.39, up=1.11) if OPT.get("portrait") else dict(scale=1.0, right=0.0, up=0.0)
# Where the page's reflections were seen from, cm. levels/bolt/metal.ts bends its rays round this point.
PROBE = (-0.9, -0.8, 0.5)
SUN = float(OPT.get("sun", 7.5))
# The camera is balanced for the light in the room, which two panes of glass and an oak floor have turned yellow.
BALANCE = (1.02, 0.945, 1.25)


def work(name):
    return os.path.join(WORK, name)


def save_exr(path):
    settings = bpy.context.scene.render.image_settings
    settings.file_format, settings.color_depth, settings.color_mode = "OPEN_EXR", "16", "RGB"
    bpy.context.scene.render.filepath = path
    bpy.ops.render.render(write_still=True)
    print("[bolt] wrote", path)


def panorama(path, at, width, samples):
    """Equirectangular picture whose middle column looks along +X, the way Blender and three.js read one back."""
    scene = bpy.context.scene
    data = bpy.data.cameras.new("Probe")
    data.type, data.panorama_type = "PANO", "EQUIRECTANGULAR"
    data.clip_start, data.clip_end = 0.001, 100000
    cam = bpy.data.objects.new("Probe", data)
    cam.location, cam.rotation_euler = at, (math.pi / 2, 0, -math.pi / 2)
    bpy.context.collection.objects.link(cam)
    scene.camera = cam
    scene.render.resolution_x, scene.render.resolution_y = width, width // 2
    scene.cycles.samples = samples
    save_exr(path)


def sun_lamp(strength, towards, angle=0.53, colour=(1.0, 0.89, 0.74)):
    data = bpy.data.lights.new("Sun", "SUN")
    data.energy, data.angle, data.color = strength, math.radians(angle), colour
    obj = bpy.data.objects.new("Sun", data)
    obj.rotation_euler = towards.to_track_quat("Z", "Y").to_euler()
    bpy.context.collection.objects.link(obj)
    return obj


def room():
    """The light that reaches the bolt: the building's own model under a clear afternoon sky, without the connection."""
    scene = lib.reset(int(OPT.get("samples", 512)))
    bpy.ops.import_scene.gltf(filepath=os.path.join(PUBLIC, "model", "terrace.glb"))
    for obj in list(bpy.data.objects):
        if "Node" in obj.name or "Duct" in obj.name:
            obj.hide_render = True
    glass = bpy.data.materials.get("Glass clear")
    if glass:
        glass.node_tree.nodes.clear()
        out = glass.node_tree.nodes.new("ShaderNodeOutputMaterial")
        clear = glass.node_tree.nodes.new("ShaderNodeBsdfTransparent")
        clear.inputs[0].default_value = (0.8, 0.86, 0.835, 1)
        glass.node_tree.links.new(clear.outputs[0], out.inputs[0])
    paint = bpy.data.materials.new("Paint")
    paint.use_nodes = True

    def surface(name, colour, rough=0.8):
        m = bpy.data.materials.new(name)
        m.use_nodes = True
        m.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (*colour, 1)
        m.node_tree.nodes["Principled BSDF"].inputs["Roughness"].default_value = rough
        return m

    floor, wall, ground = surface("Oak", (0.36, 0.22, 0.12), 0.45), surface("Plaster", (0.72, 0.70, 0.66)), surface("Ground", (0.17, 0.165, 0.14))
    r = ANCHORS["room"]
    (x0, x1), (y0, y1), z0, z1 = r["x"], r["y"], r["floor"], r["ceiling"]
    parts.box("Floor", (x0, y0, z0), (x1, y1, z0 + 0.02), floor)
    parts.box("North wall", (x0, y1, z0), (x1, y1 + 0.1, z1), wall)
    parts.box("West wall", (x0 - 0.1, y0, z0), (x0, y1, z1), wall)
    parts.box("Table", (5.2, -3.4, z0 + 0.72), (7.6, -2.3, z0 + 0.75), floor)
    parts.box("Ground", (-3000, -3000, -0.5), (3000, 3000, -0.05), ground)
    world = bpy.data.worlds.new("World")
    scene.world = world
    world.use_nodes = True
    sky = world.node_tree.nodes.new("ShaderNodeTexSky")
    sky.sky_type = "NISHITA"
    sky.sun_disc = False
    sky.sun_elevation = math.asin(TO_SUN.z)
    sky.sun_rotation = math.atan2(TO_SUN.x, TO_SUN.y)
    world.node_tree.links.new(sky.outputs[0], world.node_tree.nodes["Background"].inputs[0])
    world.node_tree.nodes["Background"].inputs[1].default_value = 0.22
    sun_lamp(14.0, TO_SUN)
    scene.cycles.max_bounces = 14
    panorama(work("room.exr"), ORIGIN + Vector((-0.03, -0.03, 0.02)), 1024, int(OPT.get("room_samples", 2048)))


def in_metres(g):
    """The shaded point in the building's metres, so a marker stroke has its streaks where the connection stop has them."""
    node = g.tree.nodes.new("ShaderNodeVectorMath")
    node.operation = "MULTIPLY_ADD"
    g.tree.links.new(g.position, node.inputs[0])
    node.inputs[1].default_value, node.inputs[2].default_value = (0.01, 0.01, 0.01), parts.HOME
    return node.outputs[0]


def chalk():
    """The fitter's strokes on the plate, one object. Their first UVs run in mm along y and z, like the plate's."""
    strokes = node_marks.on_plate(node_materials.marker("MarkerWhite", node_marks.WHITE, place=in_metres), 0.0003)
    bpy.ops.object.select_all(action="DESELECT")
    for obj in strokes:
        parts.about_bolt(obj).select_set(True)
    bpy.context.view_layer.objects.active = strokes[0]
    bpy.ops.object.join()
    data = strokes[0].data
    for v in data.vertices:
        # Paint, not a strip of card: from this close the gap the other stop leaves under it would throw a shadow.
        v.co.x = parts.PLATE - 0.012
    for loop, uv in zip(data.loops, data.uv_layers[0].data):
        co = data.vertices[loop.vertex_index].co
        uv.uv = (co.y * 10, co.z * 10)
    lightmap_layer(strokes[0], "plate")
    return strokes[0]


def weld(material):
    """The connection stop's own bead, with its first UVs in mm."""
    obj = parts.about_bolt(node_welds.beside_hero(material))
    for uv in obj.data.uv_layers[0].data:
        uv.uv = uv.uv * TILE["steel"] * 1000
    return obj


def build():
    """The connection at the bolt, in centimetres, lit by the room picture and the sun."""
    scene = lib.reset(int(OPT.get("samples", 256)))
    # The sun mirrored off the washer's rim would lie on the plate as a white glow. A camera sees next to nothing of it
    # on real zinc, which is never that clean; without it the plate darkens towards the washer, as it should.
    scene.cycles.caustics_reflective = scene.cycles.caustics_refractive = False
    lib.world_hdri(work("room.exr"), float(OPT.get("room", 1.6)))
    tree = scene.world.node_tree
    link = tree.nodes["Background"].inputs["Color"].links[0]
    balance = tree.nodes.new("ShaderNodeVectorMath")
    balance.operation, balance.inputs[1].default_value = "MULTIPLY", BALANCE
    tree.links.new(link.from_socket, balance.inputs[0])
    tree.links.new(balance.outputs[0], tree.nodes["Background"].inputs["Color"])
    sun_lamp(SUN, TO_GLINT, 2.0, (1.0, 0.86, 0.68))
    metal = mats.zinc("Zinc", WORK)
    marked = mats.zinc("Zinc top", WORK, marks="round")
    raised = mats.zinc("Zinc marks", WORK, marks="on")
    flat = mats.zinc("Zinc washer", WORK, edge=0.02, bare_gain=0.6)
    paint, bead = mats.mica_paint("Paint", WORK, 0.08), mats.mica_paint("Paint weld", WORK)
    made = {}
    made["head"] = parts.smooth_head("Head", metal, cap=marked)
    made["marks"] = parts.relief("Marks", np.load(work("relief.npy")), raised)
    made["washer"] = parts.washer("Washer", flat)
    made["plate"] = parts.box("Plate", (parts.PLATE, -8, -34), (5.0, 22, 20), mats.mica_paint("Paint plate", WORK, 0.08, seated=True), 0.12)
    made["column"] = parts.box("Column flange", (5.0, -8, -120), (7.25, 22, 48), paint, 0.1)
    made["web"] = parts.box("Web", (-120, 6.275, -29.2), (parts.PLATE, 7.725, 15.2), paint)
    made["top"] = parts.box("Top flange", (-120, -8, 15.2), (parts.PLATE, 22, 18.0), paint, 0.1)
    made["bottom"] = parts.box("Bottom flange", (-120, -8, -32), (parts.PLATE, 22, -29.2), paint, 0.1)
    made["weld"], made["chalk"] = weld(bead), chalk()
    # Those behind the web do not show from here.
    for i, (at, turn) in enumerate(n for n in parts.NEIGHBOURS if n[0][0] == 0):
        made[f"head {i}"] = parts.smooth_head(f"Neighbour {i}", metal, at, turn, 96, cap=marked)
        made[f"washer {i}"] = parts.washer(f"Neighbour washer {i}", flat, at, 96)
    parts.posts(paint, TO_GLINT)
    return scene, made


def still(name, width, height, samples):
    scene = bpy.context.scene
    az, el, k = math.radians(REST["azimuth"]), math.radians(REST["elevation"]), UPRIGHT["scale"]
    right = Vector((math.cos(az), math.sin(az), 0))
    up = Vector((-math.sin(az) * math.sin(el), math.cos(az) * math.sin(el), math.cos(el)))
    look_at = Vector(LOOK_AT) - (right * UPRIGHT["right"] + up * UPRIGHT["up"]) / k
    cam = lib.orbit_camera("Rest", tuple(look_at), **{**REST, "distance": REST["distance"] / k})
    # f/8 on a macro lens, in centimetres: the head holds, the plate melts.
    cam.data.dof.use_dof = True
    cam.data.dof.focus_distance = REST["distance"] / k - float(OPT.get("focus", 0.5))
    cam.data.dof.aperture_fstop = cam.data.lens * 0.001 / (float(OPT.get("aperture", 0.5)) / k)
    cam.data.dof.aperture_blades = 9
    scene.camera = cam
    scene.render.resolution_x, scene.render.resolution_y = width, height
    scene.cycles.samples = samples
    save_exr(work(name))


def bake(made):
    """Light on the painted steel and the washer without the page's own sun: sky and room, plus what the sun bounces."""
    sun = bpy.data.objects["Sun"]
    jobs = [("plate", 1024), ("web", 512), ("weld", 256), ("washer", 256), ("top", 256)]
    for key, size in jobs:
        obj = made[key]
        for mod in list(obj.modifiers):
            bpy.ops.object.select_all(action="DESELECT")
            bpy.context.view_layer.objects.active = obj
            bpy.ops.object.modifier_apply(modifier=mod.name)
        lightmap_layer(obj, key)
        samples = int(OPT.get("bake_samples", 512))
        sun.hide_render = True
        lib.bake_lightmap(obj, work(f"{key}-sky.exr"), size, samples, direct=True)
        sun.hide_render = False
        lib.bake_lightmap(obj, work(f"{key}-all.exr"), size, samples, direct=False)
        world = bpy.context.scene.world.node_tree.nodes["Background"].inputs["Strength"]
        keep, world.default_value = world.default_value, 0.0
        lib.bake_lightmap(obj, work(f"{key}-sun.exr"), size, samples, direct=False)
        world.default_value = keep


def lightmap_layer(obj, key):
    """Plate, web and flange get their visible face laid flat and enlarged round the bolt; the rest unwraps itself."""
    data = obj.data
    if key == "weld":
        # One strip, along the bead and across it.
        drawn, strip = data.uv_layers[0].data, data.uv_layers.new(name="Lightmap").data
        lo, hi = ([side(uv.uv[k] for uv in drawn) for k in (0, 1)] for side in (min, max))
        for uv, at in zip(strip, drawn):
            uv.uv = [0.01 + 0.98 * (at.uv[k] - lo[k]) / (hi[k] - lo[k]) for k in (0, 1)]
        return
    if key not in ("plate", "web", "top"):
        lib.lightmap_uv(obj, 0.01)
        return
    layer = data.uv_layers.new(name="Lightmap")
    axes = {"plate": (1, 2), "web": (0, 2), "top": (0, 1)}[key]
    lo, hi = {"plate": ((-9, -9), (7, 9)), "web": ((-22, -10), (2.2, 10)), "top": ((-30, -8), (2, 6.3))}[key]
    # The far side of the box lands on the same spot and would bake its darkness over the light: park it outside.
    seen = Vector({"plate": (-1, 0, 0), "web": (0, -1, 0), "top": (0, 0, -1)}[key])
    for face in data.polygons:
        away = 3 if face.normal.dot(seen) < -0.05 else 0
        for i in face.loop_indices:
            co = data.vertices[data.loops[i].vertex_index].co
            layer.data[i].uv = [(co[a] - lo[k]) / (hi[k] - lo[k]) + away for k, a in enumerate(axes)]


def main():
    if "room" in STAGES:
        room()
    if not set(STAGES) - {"room"}:
        return
    scene, made = build()
    if "plate" in STAGES:
        still(OPT.get("name", "plate") + ".exr", int(OPT.get("width", 2560)), int(OPT.get("height", 1440)), scene.cycles.samples)
    if "env" in STAGES:
        hero = [made[k] for k in ("head", "marks", "washer")]
        for obj in hero:
            obj.hide_render = True
        # Without the washer's shade and the stripe: they are where the bolt is, not in what it mirrors.
        made["plate"].data.materials[0] = made["column"].data.materials[0]
        panorama(work("env.exr"), PROBE, 512, 1024)
        for obj in hero:
            obj.hide_render = False
    if "bake" in STAGES:
        bake(made)
    if "glb" in STAGES:
        keep = ("marks", "washer", "plate", "column", "web", "top", "weld", "chalk", "head 0", "washer 0", "head 1", "washer 1")
        bpy.ops.object.select_all(action="DESELECT")
        for key in keep:
            made[key].name = key.replace(" ", "-")
            made[key].select_set(True)
        # The page brings its own materials (levels/bolt/metal.ts), so the file holds shapes only.
        bpy.ops.export_scene.gltf(filepath=work("bolt-raw.glb"), export_format="GLB", use_selection=True, export_yup=True,
                                  export_apply=True, export_materials="NONE", export_animations=False)


main()
