# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""The real place around the building, from the survey `world/city/` prepares: relief, houses, every tree one by one.

Everything within FAR is drawn live by the page; what lies beyond is tagged `beyond` and ends up in the hills picture.
"""
import math
import os
import random
import sys

import bpy
import numpy as np

sys.path.append(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "city"))
import building_ground  # noqa: E402
import windows  # noqa: E402
from building_light import HAZE  # noqa: E402
from nodes import Graph  # noqa: E402

# x0, x1, y0, y1. The garden in building_site.py takes the place of the survey inside GARDEN.
GARDEN = (-26.0, 53.0, -40.0, 21.0)
FAR = (-260.0, 160.0, -100.0, 260.0)
LAKE = -1.45
# The court needs these places: x, y, reach.
CLEAR = [(0.0, 0.0, 19.0)]
# No surveyed tree may stand between the visitor and the house, at stop 2 or on the way to stop 3: azimuths as in
# journey.ts, and reach.
VIEW = (-75.0, 33.0, 110.0)
# Facades get their relief as far as the visitor at rest can tell: from where, and metres.
PLASTER = (0.30, 0.275, 0.24)
RELIEF_EYE, RELIEF = (38.5, -92.5, 4.5), 330.0
# Models of shared_trees.py: height and crown radius as built.
MODELS = {"linden": (15.3, 8.6), "plane": (9.2, 4.0), "spruce": (17.2, 3.6)}


def veil(material, start=45.0, reach=2500.0, most=0.85):
    """Adds the afternoon haze to anything far away: light scattered in between, growing with the distance."""
    tree = material.node_tree
    out = tree.nodes["Material Output"]
    if out.get("veiled"):
        return material
    out["veiled"] = True
    surface = out.inputs["Surface"].links[0].from_socket
    camera, glow, mix = (tree.nodes.new(k) for k in ("ShaderNodeCameraData", "ShaderNodeEmission", "ShaderNodeMixShader"))
    glow.inputs[0].default_value = (*HAZE, 1)
    amount = tree.nodes.new("ShaderNodeMath")
    amount.operation = "SUBTRACT"
    amount.inputs[1].default_value = start
    tree.links.new(camera.outputs["View Distance"], amount.inputs[0])
    fall = tree.nodes.new("ShaderNodeMath")
    fall.operation = "DIVIDE"
    fall.inputs[1].default_value = -reach
    tree.links.new(amount.outputs[0], fall.inputs[0])
    decay = tree.nodes.new("ShaderNodeMath")
    decay.operation = "EXPONENT"
    tree.links.new(fall.outputs[0], decay.inputs[0])
    share = tree.nodes.new("ShaderNodeMapRange")
    share.name = "Veil"
    for i, v in enumerate((None, 1.0, 0.0, 0.0, most)):
        if v is not None:
            share.inputs[i].default_value = v
    tree.links.new(decay.outputs[0], share.inputs[0])
    tree.links.new(share.outputs[0], mix.inputs[0])
    tree.links.new(surface, mix.inputs[1])
    tree.links.new(glow.outputs[0], mix.inputs[2])
    tree.links.new(mix.outputs[0], out.inputs["Surface"])
    return material


def unveil():
    """Takes the haze out again: the page adds its own, by the visitor's real distance."""
    for material in bpy.data.materials:
        node = material.node_tree.nodes.get("Veil") if material.node_tree else None
        if node:
            node.inputs[4].default_value = 0.0


def within(x, y, box):
    return (x > box[0]) & (x < box[1]) & (y > box[2]) & (y < box[3])


def quick(name, verts, faces, material, uv=None, tone=None, smooth=False, tag="beyond"):
    """A mesh from arrays: `faces` (n, 3 or 4) of vertex numbers, `uv` and `tone` for each vertex."""
    used, flat = np.unique(faces, return_inverse=True)
    verts, faces = verts[used], flat.reshape(faces.shape)
    mesh = bpy.data.meshes.new(name)
    mesh.vertices.add(len(verts))
    mesh.vertices.foreach_set("co", verts.astype("f4").ravel())
    mesh.loops.add(faces.size)
    mesh.loops.foreach_set("vertex_index", faces.astype("i4").ravel())
    mesh.polygons.add(len(faces))
    mesh.polygons.foreach_set("loop_start", np.arange(0, faces.size, faces.shape[1], dtype="i4"))
    mesh.polygons.foreach_set("use_smooth", np.full(len(faces), smooth))
    if uv is not None:
        mesh.uv_layers.new(name="UVMap").data.foreach_set("uv", uv[used][faces.ravel()].astype("f4").ravel())
    if tone is not None:
        colour = np.ones((len(verts), 4), "f4")
        colour[:, :3] = tone[used]
        mesh.color_attributes.new("tone", "FLOAT_COLOR", "POINT").data.foreach_set("color", colour.ravel())
    mesh.update()
    if material:
        mesh.materials.append(material)
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    obj["context"] = tag
    return obj


def picture(name, path, grain=0.0, tone=False, rough=0.95):
    """A photograph on a surface, with grit it is too coarse to hold, or times the colour of each house."""
    g = Graph(name)
    image = g.tree.nodes.new("ShaderNodeTexImage")
    image.image = bpy.data.images.load(path, check_existing=True)
    image.image.alpha_mode = "CHANNEL_PACKED"
    colour = image.outputs[0]
    if grain:
        colour = g.tint(colour, g.ramp(g.noise(9.0, 8), 0.3, 0.7, 1 - grain, 1 + grain))
    if tone:
        wall = g.tree.nodes.new("ShaderNodeAttribute")
        wall.attribute_name = "tone"
        colour = g.blend(1.0, colour, wall.outputs[0], "MULTIPLY")
        g.set("Roughness", g.ramp(image.outputs[1], 0.75, 0.95, 0.9, 0.05))
    else:
        g.set("Roughness", rough)
    g.set("Base Color", colour)
    g.set("Specular IOR Level", 0.5 if tone else 0.15)
    return veil(g.material)


def grid(name, half, z, material, keep, tag, uv_half):
    """A square height grid, rows north to south."""
    n = z.shape[0]
    axis = -half + (np.arange(n) + 0.5) * 2 * half / n
    x, y = np.meshgrid(axis, -axis)
    verts = np.stack([x, y, z], -1).reshape(-1, 3)
    i = np.arange(n * n).reshape(n, n)
    quads = np.stack([i[1:, :-1], i[1:, 1:], i[:-1, 1:], i[:-1, :-1]], -1).reshape(-1, 4)
    # The lake's bed is noise in the survey and would pierce the water: only dry land stays.
    if tag == "context-terrain":
        quads = quads[verts[quads][..., 2].max(1) > LAKE + 0.2]
    mid = verts[quads].mean(1)
    return quick(name, verts, quads[keep(mid[:, 0], mid[:, 1])], material, (verts[:, :2] + uv_half) / (2 * uv_half), smooth=True, tag=tag)


def land(data, city, site):
    """Relief in clean materials around the house, under the aerial photograph where the hills begin."""
    near, wide = os.path.join(city, "ground0.png"), os.path.join(city, "ground1.png")
    outside = lambda x, y: (np.abs(x) > 102) | (np.abs(y) > 102)
    data["close"] = building_ground.even(data["close"])
    for name, half, z, path, keep, tag in (
            ("terrain close", 102.4, data["close"], near, lambda x, y: ~within(x, y, GARDEN), "context-terrain"),
            ("terrain", 409.6, data["round"] - 0.02, wide, lambda x, y: outside(x, y) & within(x, y, FAR), "context-terrain"),
            ("terrain beyond", 409.6, data["round"] - 0.02, wide, lambda x, y: outside(x, y) & ~within(x, y, FAR), "beyond")):
        building_ground.dress(grid(name, half, z, None, keep, tag, half), path, half, veil)
    z = np.load(os.path.join(site, "near-h.npy")).astype("f4")
    z = np.where(np.load(os.path.join(site, "near-w.npy")), z - 6, z)
    step = max(1, z.shape[0] // 1024)  # A point every 12 m is plenty for hills.
    z = z[step // 2::step, step // 2::step]
    image = bpy.data.images.load(os.path.join(site, "near-c.png"))
    size = image.size[0]
    flat = np.empty(size * size * 4, "f4")
    image.pixels.foreach_get(flat)
    fine = size // z.shape[0]
    if fine * z.shape[0] == size:
        rgb = flat.reshape(size, size, 4)[::-1, :, :3][fine // 2::fine, fine // 2::fine]
        green = (rgb.mean(-1) < 0.33) & (rgb[..., 1] >= rgb[..., 0]) & (z > 6)
        z = z + green * (9 + 13 * np.random.default_rng(4).random(z.shape, "f4"))
    grid("hills", 6000, z, picture("hills", os.path.join(site, "near-c.png")), lambda x, y: (np.abs(x) > 408) | (np.abs(y) > 408), "beyond", 6000)


def water():
    """The lake on a calm day: long low waves, ripples in patches where the breeze touches down."""
    g = Graph("context lake")
    g.set("Base Color", (0.006, 0.026, 0.030))
    g.set("Roughness", 0.04)
    # As through a polarising filter: half of the mirror image, so the water keeps its own dark green.
    g.set("IOR", 1.17)
    swell = g.noise((0.22, 0.5, 1.0), 2, 0.5)
    ripple = g.mul(g.noise((1.3, 2.9, 1.0), 4, 0.6), g.ramp(g.noise((0.018, 0.045, 1.0), 3), 0.42, 0.62, 0.12, 0.42))
    g.bump(g.add(swell, ripple), 0.017)
    return g.material


def toned(name, rough=0.9):
    """Plain surfaces, each part in the colour of its own."""
    g = Graph(name)
    tone = g.tree.nodes.new("ShaderNodeAttribute")
    tone.attribute_name = "tone"
    g.set("Base Color", g.tint(tone.outputs[0], g.ramp(g.noise(0.9, 6), 0.3, 0.7, 0.82, 1.12)))
    g.set("Roughness", rough)
    return veil(g.material)


def wide_bays(path):
    """Which of the sixteen bays of a modern facade carry the wide window: [row from below][column], glass in alpha."""
    image = bpy.data.images.load(path, check_existing=True)
    size = image.size[0]
    flat = np.empty(size * size * 4, "f4")
    image.pixels.foreach_get(flat)
    glass, bay = flat.reshape(size, size, 4)[..., 3], size // 4
    return [[bool(glass[int((row + 1.2 / 2.95) * bay), int((column + 2.2 / 3) * bay)] > 0.35) for column in range(4)] for row in range(4)]


def houses(data, city):
    """Walls with the windows of world/city/facade.py, roofs in one tone each. Plaster next door is warm and a little
    grey with age, so that the new house is the brightest; surrounds, sills and balconies stand out from the walls."""
    walls, roofs, kind = data["walls"], data["roofs"], data["kind"]
    away = np.linalg.norm(walls.mean(1)[:, :2], axis=1)
    pale = np.clip((data["tint"].max(1) - 0.5) / 0.1, 0, 1) * np.clip((420 - away) / 200, 0, 1)
    plain = data["tint"].mean(1, keepdims=True)
    tint = (data["tint"] * 0.75 + plain * 0.25) * (1 + pale[:, None] * (np.array([0.66, 0.60, 0.50]) - 1))
    # Red-brown houses, one of them next door, would draw the eye from ours: quiet grey-beige plaster instead.
    tint[data["tint"][:, 0] > 1.5 * data["tint"][:, 1]] = np.array(PLASTER) * 0.61
    for part, tris in (("near", True), ("beyond", False)):
        tag = "context-walls" if tris else "beyond"
        centre = walls.mean(1)
        here = within(centre[:, 0], centre[:, 1], FAR) == tris
        for k in range(4):
            pick = here & (kind == k)
            if pick.any():
                verts = walls[pick].reshape(-1, 3)
                quick(f"walls {part} {k}", verts, np.arange(len(verts)).reshape(-1, 3), picture(f"facade {k}", os.path.join(city, f"facade-{k}.png"), tone=True),
                      data["bay"][pick].reshape(-1, 2) / 4, np.repeat(tint[pick] / 0.61, 3, 0), tag=tag)
        centre = roofs.mean(1)
        here = within(centre[:, 0], centre[:, 1], FAR) == tris
        verts = roofs[here].reshape(-1, 3)
        quick(f"roofs {part}", verts, np.arange(len(verts)).reshape(-1, 3), toned("roofs", 0.75), None, np.repeat(data["roof_tone"][here], 3, 0),
              tag="context-roofs" if tris else "beyond")
    shapes, tones = windows.relief(walls, data["bay"], kind, RELIEF_EYE, wide_bays(os.path.join(city, "facade-2.png")), RELIEF)
    verts = shapes.reshape(-1, 3)
    quick("relief", verts, np.arange(len(verts)).reshape(-1, 3), toned("relief", 0.7), None, np.repeat(tones, 3, 0) * 0.8, tag="relief")
    verts = data["far"].reshape(-1, 3)
    quick("far houses", verts, np.arange(len(verts)).reshape(-1, 3), toned("far houses"), None, np.repeat(data["far_colour"], 3, 0))


def in_view(x, y):
    return VIEW[0] < math.degrees(math.atan2(x, -y)) < VIEW[1] and math.hypot(x, y) < VIEW[2]


def tree_models(folder):
    """The near versions of shared_trees.py, by name."""
    found = {}
    for kind in MODELS:
        with bpy.data.libraries.load(os.path.join(folder, f"{kind}-near.blend")) as (source, target):
            target.objects = [n for n in source.objects if n == f"{kind}-near"]
        found[kind] = target.objects[0].data
        for material in found[kind].materials:
            veil(material)
    return found


def forest(rows, folder, rng):
    """Every surveyed tree as one of the shared models, at its own height and spread; shrubs are small trees sunk in."""
    meshes, count = tree_models(folder), 0
    for x, y, z, height, radius, red, green, blue in rows:
        if height > 3.4 and in_view(x, y) or any(math.hypot(x - a, y - b) < r for a, b, r in CLEAR):
            continue
        slim = height / max(radius, 0.4)
        kind = "spruce" if slim > 3.4 and blue / max(green, 1e-3) > 0.55 or slim > 5 else "linden" if height > 10.5 else "plane"
        tall, wide = MODELS[kind]
        obj = bpy.data.objects.new(f"survey {kind}", meshes[kind])
        obj.location, obj.rotation_euler[2] = (x, y, z - 0.1), rng.uniform(0, 6.28)
        across = min(1.6, max(0.12, radius * 1.08 / wide))
        obj.scale = (across, across, min(1.9, max(0.15, height / tall)))
        bpy.context.scene.collection.objects.link(obj)
        obj["context"] = "context-tree" if within(x, y, FAR) else "beyond"
        obj["kind"] = kind
        count += 1
    print(f"[building] {count} surveyed trees")


def build(work, seed=3):
    """`work` holds the folders city, site and trees with what their scripts made."""
    city, site = os.path.join(work, "city"), os.path.join(work, "site")
    data = dict(np.load(os.path.join(city, "outlook.npz")))
    land(data, city, site)
    houses(data, city)
    box = 8000.0
    quick("lake", np.array([(-box, -box, LAKE), (box, -box, LAKE), (box, box, LAKE), (-box, box, LAKE)]), np.array([[0, 1, 2, 3]]), water(), tag="context-lake")
    rng = random.Random(seed)
    forest([*data["trees"], *building_ground.shrubs(rng, data["close"], 102.4)], os.path.join(work, "trees"), rng)
