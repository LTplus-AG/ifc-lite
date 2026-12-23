# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""outlook.py SITE_WORK CITY_WORK view|pano OUT_STEM [scale] [samples]: what the upper room sees, scene-linear.

view: the sharp part behind the glass, compass 72 to 172, 25 degrees below to 30 above the horizon, 34 pixels a degree.
pano: all round, 4096 x 2048, centre column north, for light and reflections.
Writes OUT_STEM-raw.exr and OUT_STEM-far.exr (distance / 200 km); `outlook_air.py` adds the air. Units are metres.
The sun disc is not in the sky: the level that uses the picture adds the lamp.
"""
import math
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "site"))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bpy  # noqa: E402
import garden  # noqa: E402
import harbour  # noqa: E402
import leaves  # noqa: E402
import numpy as np  # noqa: E402
import plot  # noqa: E402
import stage  # noqa: E402
from outlook_mesh import grid_mesh, triangles  # noqa: E402
from stage import lib  # noqa: E402

EYE = (8.0, -2.5, 8.4)
LAKE = -1.45
VIEW = (72.0, 172.0, -25.0, 30.0, 34)


def toned(name, picture=None, roughness=0.9):
    """Base colour from the `tone` attribute, times a picture of a facade where one is given."""
    material = stage.plain_material(name, (1, 1, 1), roughness)
    tree = material.node_tree
    shader = tree.nodes["Principled BSDF"]
    tone = tree.nodes.new("ShaderNodeAttribute")
    tone.attribute_name = "tone"
    if not picture:
        tree.links.new(tone.outputs["Color"], shader.inputs["Base Color"])
        return material
    image = tree.nodes.new("ShaderNodeTexImage")
    image.image = bpy.data.images.load(picture)
    image.image.alpha_mode = "CHANNEL_PACKED"
    mix = tree.nodes.new("ShaderNodeMix")
    mix.data_type, mix.blend_type = "RGBA", "MULTIPLY"
    mix.inputs["Factor"].default_value = 1
    tree.links.new(image.outputs["Color"], mix.inputs["A"])
    tree.links.new(tone.outputs["Color"], mix.inputs["B"])
    tree.links.new(mix.outputs["Result"], shader.inputs["Base Color"])
    glass = tree.nodes.new("ShaderNodeMapRange")
    glass.inputs["From Min"].default_value, glass.inputs["From Max"].default_value = 0.75, 0.95
    glass.inputs["To Min"].default_value, glass.inputs["To Max"].default_value = 0.9, 0.05
    tree.links.new(image.outputs["Alpha"], glass.inputs["Value"])
    tree.links.new(glass.outputs["Result"], shader.inputs["Roughness"])
    return material


def ground_material(name, path, grain):
    """The aerial photograph with blades, clods and grit it is too coarse to hold."""
    material = stage.image_material(name, path)
    tree = material.node_tree
    shader = tree.nodes["Principled BSDF"]
    picture = next(n for n in tree.nodes if n.type == "TEX_IMAGE")
    place = tree.nodes.new("ShaderNodeTexCoord")
    noise = tree.nodes.new("ShaderNodeTexNoise")
    noise.inputs["Scale"].default_value, noise.inputs["Detail"].default_value = 26, 6
    tree.links.new(place.outputs["Object"], noise.inputs["Vector"])
    span = tree.nodes.new("ShaderNodeMapRange")
    span.inputs["From Min"].default_value, span.inputs["From Max"].default_value = 0.3, 0.7
    span.inputs["To Min"].default_value, span.inputs["To Max"].default_value = 1 - grain, 1 + grain
    tree.links.new(noise.outputs["Fac"], span.inputs["Value"])
    mix = tree.nodes.new("ShaderNodeMix")
    mix.data_type, mix.blend_type = "RGBA", "MULTIPLY"
    mix.inputs["Factor"].default_value = 1
    tree.links.new(picture.outputs["Color"], mix.inputs["A"])
    tree.links.new(span.outputs["Result"], mix.inputs["B"])
    tree.links.new(mix.outputs["Result"], shader.inputs["Base Color"])
    bump = tree.nodes.new("ShaderNodeBump")
    bump.inputs["Strength"].default_value, bump.inputs["Distance"].default_value = 0.35, 0.012
    tree.links.new(noise.outputs["Fac"], bump.inputs["Height"])
    tree.links.new(bump.outputs["Normal"], shader.inputs["Normal"])
    return material


def water_material():
    """Open water: short wind waves in patches of stronger and weaker breeze."""
    material = stage.plain_material("lake", (0.006, 0.026, 0.030), 0.04)
    tree = material.node_tree
    shader = tree.nodes["Principled BSDF"]
    shader.inputs["IOR"].default_value = 1.333
    place = tree.nodes.new("ShaderNodeTexCoord")

    def field(scale, detail, stretch=(1, 1, 1)):
        turn = tree.nodes.new("ShaderNodeMapping")
        turn.inputs["Rotation"].default_value[2] = math.radians(35)
        turn.inputs["Scale"].default_value = stretch
        noise = tree.nodes.new("ShaderNodeTexNoise")
        noise.inputs["Scale"].default_value, noise.inputs["Detail"].default_value = scale, detail
        tree.links.new(place.outputs["Object"], turn.inputs["Vector"])
        tree.links.new(turn.outputs["Vector"], noise.inputs["Vector"])
        return noise.outputs["Fac"]
    breeze = tree.nodes.new("ShaderNodeMapRange")
    breeze.inputs["From Min"].default_value, breeze.inputs["From Max"].default_value = 0.42, 0.60
    breeze.inputs["To Min"].default_value, breeze.inputs["To Max"].default_value = 0.10, 0.62
    tree.links.new(field(0.0042, 4, (0.35, 1, 1)), breeze.inputs["Value"])
    last = None
    for scale, detail, height in ((0.22, 3, 0.22), (1.1, 5, 0.09)):
        bump = tree.nodes.new("ShaderNodeBump")
        bump.inputs["Distance"].default_value = height
        tree.links.new(breeze.outputs["Result"], bump.inputs["Strength"])
        tree.links.new(field(scale, detail, (0.45, 1, 1)), bump.inputs["Height"])
        if last:
            tree.links.new(last.outputs["Normal"], bump.inputs["Normal"])
        last = bump
    tree.links.new(last.outputs["Normal"], shader.inputs["Normal"])
    return material


def sails():
    """Five yachts out on the water: white hull, mainsail and jib, each on its own tack."""
    white, hull = stage.plain_material("sail", (0.80, 0.79, 0.75), 0.7), stage.plain_material("hull", (0.70, 0.70, 0.68), 0.3)
    for compass, away, heading, size in ((117, 620, 60, 9.0), (128, 1150, 75, 10.5), (137, 760, 250, 8.0), (149, 1500, 85, 11.0), (156, 980, 240, 8.5)):
        a = math.radians(compass)
        x, y = EYE[0] + math.sin(a) * away, EYE[1] + math.cos(a) * away
        s = size / 9
        deck = [(4.4, 0, 0.9), (1.5, 1.25, 0.75), (-3.9, 0.95, 0.7), (-3.9, -0.95, 0.7), (1.5, -1.25, 0.75)]
        keel = [(3.9, 0, -0.2), (1.2, 0.9, -0.2), (-3.5, 0.7, -0.2), (-3.5, -0.7, -0.2), (1.2, -0.9, -0.2)]
        parts = [(hull, deck + keel, [(0, 1, 2, 3, 4)] + [(k, k + 5, (k + 1) % 5 + 5, (k + 1) % 5) for k in range(5)]),
                 (white, [(0.7, 0, 1.6), (0.5, 0, 11.8), (-3.6, 0.9, 1.7), (-1.9, 0.75, 5.8)], [(0, 1, 3, 2)]),
                 (white, [(4.2, 0, 1.1), (0.8, 0, 9.6), (0.4, 0.95, 1.5)], [(0, 1, 2)])]
        for material, points, faces in parts:
            mesh = bpy.data.meshes.new("yacht")
            mesh.from_pydata(points, [], faces)
            mesh.materials.append(material)
            obj = bpy.data.objects.new("yacht", mesh)
            obj.location, obj.scale = (x, y, LAKE), (s, s, s)
            obj.rotation_euler = (math.radians(7), 0, math.radians(90 - heading))
            bpy.context.collection.objects.link(obj)


def coping():
    """The granite edge of the neighbours' quay, along the line the photograph shows."""
    line = garden.QUAY
    points, faces = [], []
    for k, (x, y) in enumerate(line):
        points += [(x, y - 0.45, LAKE - 0.5), (x, y - 0.45, -0.18), (x, y + 0.45, -0.18), (x, y + 0.45, -0.6)]
        if k:
            q = 4 * k
            faces += [(q - 4 + j, q + j, q + j + 1, q - 3 + j) for j in range(3)]
    mesh = bpy.data.meshes.new("coping")
    mesh.from_pydata(points, [], faces)
    mesh.materials.append(stage.plain_material("granite", (0.42, 0.41, 0.39), 0.8))
    bpy.context.collection.objects.link(bpy.data.objects.new("coping", mesh))


def far_country(site, sector):
    """Relief at the resolution of its sources inside the view, coarse elsewhere. Forests get the height of their trees."""
    def seen(x, y):
        bearing = np.degrees(np.arctan2(x - EYE[0], y - EYE[1])) % 360
        return (bearing > VIEW[0] - 6) & (bearing < VIEW[1] + 6)
    for name, hole, step in (("near", 405, 1 if sector else 3), ("mid", 5900, 1 if sector else 2), ("alps", 23500, 1 if sector else 2), ("wide", 74000, 1)):
        half = stage.HALF[name]
        z = np.load(os.path.join(site, f"{name}-h.npy")).astype("f4")
        z = np.where(np.load(os.path.join(site, f"{name}-w.npy")), z - 6, z)
        if name in ("near", "mid"):
            image = bpy.data.images.load(os.path.join(site, f"{name}-c.png"))
            size = image.size[0]
            flat = np.empty(size * size * 4, "f4")
            image.pixels.foreach_get(flat)
            rgb = flat.reshape(size, size, 4)[::-1, :, :3]
            green = (rgb.mean(-1) < 0.33) & (rgb[..., 1] >= rgb[..., 0]) & (z > 6)
            rough = np.random.default_rng(4).random(z.shape, dtype="f4")
            z = z + green * ((9 + 13 * rough) if name == "near" else (14 + 5 * rough))
        z = z[::step, ::step]
        cell = 2 * half / z.shape[0]
        grid_mesh(name, -half, half, cell, z, stage.image_material(name, os.path.join(site, f"{name}-c.png")), hole=hole, keep=seen if sector else None, uv_half=half)


def output(stem):
    """Picture and distance as two float files."""
    scene = bpy.context.scene
    layer = bpy.context.view_layer
    layer.use_pass_mist = True
    mist = scene.world.mist_settings
    mist.start, mist.depth, mist.falloff = 0, 200000, "LINEAR"
    scene.use_nodes = True
    tree = scene.node_tree
    tree.nodes.clear()
    source = tree.nodes.new("CompositorNodeRLayers")
    for socket, ending in (("Image", "raw"), ("Mist", "far")):
        file = tree.nodes.new("CompositorNodeOutputFile")
        file.base_path = os.path.dirname(stem)
        file.format.file_format, file.format.color_depth = "OPEN_EXR", "32"
        file.format.color_mode = "RGB"
        file.file_slots[0].path = f"{os.path.basename(stem)}-{ending}-"
        tree.links.new(source.outputs[socket], file.inputs[0])


def own_ground(z, half):
    """Our plot flat at the height of its lawn, and deep water right before its wall: `level` in plot_shapes.py."""
    at = (np.arange(len(z)) + 0.5) * 2 * half / len(z) - half
    x, y = np.meshgrid(at, -at)
    x0, x1, y0, y1 = plot.GARDEN
    z = np.where((x >= x0) & (x <= x1) & (y >= y0) & (y <= y1), -0.03, z)
    return np.where((x >= x0 - 1) & (x <= x1 + 1) & (y < y0) & (y > y0 - 6), LAKE - 3.0, z).astype("f4")


def scenery(site, city, sector=False):
    """Everything that stands, grows and floats around the plot."""
    data = np.load(os.path.join(city, "outlook.npz"))
    close = own_ground(garden.levelled(data["close"]), 102.4)
    grid_mesh("lawn", -102.4, 102.4, 204.8 / 410, close, ground_material("lawn", os.path.join(city, "ground0.png"), 0.16))
    garden.plot(close)
    grid_mesh("quarter", -409.6, 409.6, 819.2 / 820, own_ground(data["round"], 409.6) - 0.02, ground_material("quarter", os.path.join(city, "ground1.png"), 0.2), hole=102)
    far_country(site, sector)
    bpy.ops.mesh.primitive_plane_add(size=16000, location=(0, 0, LAKE))
    bpy.context.object.data.materials.append(water_material())
    walls, bay, kind, tint, roofs = (data[k] for k in ("walls", "bay", "kind", "tint", "roofs"))
    for k in range(4):
        pick = kind == k
        triangles(f"walls {k}", walls[pick], tint[pick] / 0.61, bay[pick] / 4, toned(f"facade {k}", os.path.join(city, f"facade-{k}.png")))
    triangles("roofs", roofs, data["roof_tone"], None, toned("roof", roughness=0.75))
    triangles("far houses", data["far"], data["far_colour"], None, toned("far house"))
    triangles("garden", data["garden"], data["garden_tone"], None, toned("garden", roughness=0.8))
    harbour.moorings(data["boats"])
    coping()
    sails()
    leaves.plant(data["trees"], shared=os.path.join(city, "..", "trees"))


def main():
    site, city, mode, stem, *rest = lib.args()
    scale = float(rest[0]) if rest else 1.0
    scene = lib.reset(int(rest[1]) if len(rest) > 1 else 64)
    scenery(site, city, mode == "view")
    stage.sun(205, 30, 4.2, (1, 0.93, 0.83))
    stage.sky(205, 30, 0.22)
    camera = bpy.data.cameras.new("Eye")
    camera.type, camera.panorama_type = "PANO", "EQUIRECTANGULAR"
    camera.clip_start, camera.clip_end = 0.1, 400000
    eye = bpy.data.objects.new("Eye", camera)
    eye.location = EYE
    bpy.context.collection.objects.link(eye)
    scene.camera = eye
    render = scene.render
    if mode == "view":
        left, right, low, high, density = VIEW
        eye.rotation_euler = (math.pi / 2, 0, -math.radians((left + right) / 2))
        camera.longitude_min, camera.longitude_max = -math.radians((right - left) / 2), math.radians((right - left) / 2)
        camera.latitude_min, camera.latitude_max = math.radians(low), math.radians(high)
        render.resolution_x, render.resolution_y = round((right - left) * density * scale), round((high - low) * density * scale)
    else:
        eye.rotation_euler = (math.pi / 2, 0, 0)
        render.resolution_x, render.resolution_y = round(4096 * scale), round(2048 * scale)
    render.resolution_percentage = 100
    scene.view_settings.view_transform, scene.view_settings.look = "Raw", "None"
    output(stem)
    bpy.ops.render.render()
    print("outlook", mode, render.resolution_x, render.resolution_y)


if __name__ == "__main__":
    main()
