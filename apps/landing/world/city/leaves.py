# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""Trees for stills of the quarter: the shared grown trees close by, crowns of single leaf cards farther out, all instanced."""
import math
import os

import bpy
import numpy as np

KINDS = ("round", "tall", "column", "conifer")


def leaf_material(name="leaves", through_share=0.48):
    """Base colour from the object property `leaf` times the `vary` attribute; light passes through."""
    material = bpy.data.materials.new(name)
    material.use_nodes = True
    tree = material.node_tree
    shader = tree.nodes["Principled BSDF"]
    colour = tree.nodes.new("ShaderNodeAttribute")
    colour.attribute_type, colour.attribute_name = "OBJECT", "leaf"
    vary = tree.nodes.new("ShaderNodeAttribute")
    vary.attribute_name = "vary"
    mix = tree.nodes.new("ShaderNodeMix")
    mix.data_type, mix.blend_type = "RGBA", "MULTIPLY"
    mix.inputs["Factor"].default_value = 1
    tree.links.new(colour.outputs["Color"], mix.inputs["A"])
    tree.links.new(vary.outputs["Color"], mix.inputs["B"])
    tree.links.new(mix.outputs["Result"], shader.inputs["Base Color"])
    shader.inputs["Roughness"].default_value = 0.55
    through = tree.nodes.new("ShaderNodeBsdfTranslucent")
    tree.links.new(mix.outputs["Result"], through.inputs["Color"])
    both = tree.nodes.new("ShaderNodeMixShader")
    both.inputs["Fac"].default_value = through_share
    tree.links.new(shader.outputs["BSDF"], both.inputs[1])
    tree.links.new(through.outputs["BSDF"], both.inputs[2])
    tree.links.new(both.outputs["Shader"], tree.nodes["Material Output"].inputs["Surface"])
    return material


def _bark():
    material = bpy.data.materials.new("bark")
    material.use_nodes = True
    shader = material.node_tree.nodes["Principled BSDF"]
    shader.inputs["Base Color"].default_value = (0.09, 0.07, 0.05, 1)
    shader.inputs["Roughness"].default_value = 0.95
    return material


def _profile(kind, h):
    """Crown radius at height h (0 foot of the crown, 1 top), for a crown one unit wide."""
    if kind == "conifer":
        return (1 - h) ** 0.85 * 0.95 + 0.03
    if kind == "column":
        return np.sin(np.pi * np.clip(h * 0.86 + 0.1, 0, 1)) ** 0.55
    return np.sin(np.pi * np.clip(h * 0.88 + 0.08, 0, 1)) ** (0.6 if kind == "round" else 0.75)


def _mesh(kind, seed, size, height, leaves=170000):
    """A tree `height` metres tall with a crown `size` metres in radius."""
    rng = np.random.default_rng(seed)
    foot = height * {"round": 0.20, "tall": 0.17, "column": 0.10, "conifer": 0.08}[kind]
    clumps = 460
    ch = rng.beta(1.5, 1.4, clumps)
    ca = rng.uniform(0, 2 * math.pi, clumps)
    cr = _profile(kind, ch) * rng.uniform(0.62, 1.0, clumps) ** 0.8
    centre = np.stack([np.cos(ca) * cr * size, np.sin(ca) * cr * size, foot + ch * (height - foot)], 1)
    spread = np.array([0.15, 0.15, 0.075 if kind != "column" else 0.05]) * [size, size, height - foot] * rng.uniform(0.6, 1.5, (clumps, 1))
    pick = rng.integers(0, clumps, leaves)
    ball = rng.normal(size=(leaves, 3))
    ball /= np.linalg.norm(ball, axis=1, keepdims=True)
    p = centre[pick] + ball * spread[pick] * rng.uniform(0.55, 1.05, (leaves, 1)) ** 0.5
    p[:, 2] = np.maximum(p[:, 2], foot * 0.8)
    p[:, 2] *= height / p[:, 2].max()
    out = p - [0, 0, foot + (height - foot) * 0.42]
    normal = out / np.maximum(np.linalg.norm(out, axis=1, keepdims=True), 1e-3) * 0.6 + ball * 0.8 + rng.normal(0, 0.8, (leaves, 3))
    normal /= np.linalg.norm(normal, axis=1, keepdims=True)
    side = np.cross(normal, rng.normal(size=(leaves, 3)))
    side /= np.linalg.norm(side, axis=1, keepdims=True)
    along = np.cross(normal, side)
    leaf = (0.085 if kind != "conifer" else 0.07) * (size / 4.0) ** 0.4 * rng.uniform(0.7, 1.3, (leaves, 1))
    corners = np.stack([p - along * leaf, p + side * leaf * 0.62, p + along * leaf, p - side * leaf * 0.62], 1).reshape(-1, 3)
    trunk = height * 0.016 + 0.05
    a = np.linspace(0, 2 * math.pi, 9)[:-1]
    ring = np.stack([np.cos(a), np.sin(a), 0 * a], 1)
    stem = np.concatenate([ring * trunk, ring * trunk * 0.45 + [0, 0, height * 0.72]])
    vertices = np.concatenate([corners, stem])
    i = np.arange(leaves * 4).reshape(-1, 4)
    k = np.arange(8)
    walls = leaves * 4 + np.stack([k, (k + 1) % 8, (k + 1) % 8 + 8, k + 8], 1)
    quads = np.concatenate([i, walls])
    mesh = bpy.data.meshes.new(f"{kind}-{seed}")
    mesh.vertices.add(len(vertices))
    mesh.vertices.foreach_set("co", vertices.astype("f4").ravel())
    mesh.loops.add(quads.size)
    mesh.loops.foreach_set("vertex_index", quads.astype("i4").ravel())
    mesh.polygons.add(len(quads))
    mesh.polygons.foreach_set("loop_start", np.arange(0, quads.size, 4, dtype="i4"))
    mesh.polygons.foreach_set("material_index", (np.arange(len(quads)) >= leaves).astype("i4"))
    tone = (rng.uniform(0.65, 1.35, clumps)[pick] * rng.uniform(0.8, 1.2, leaves))[:, None] * np.array([[1.0, 1.0, 1.0]]) + rng.normal(0, 0.04, (leaves, 3)) * [1.2, 0.4, 0.6]
    vary = mesh.color_attributes.new("vary", "FLOAT_COLOR", "POINT")
    full = np.ones((len(vertices), 4), "f4")
    full[:leaves * 4, :3] = np.repeat(tone, 4, 0)
    vary.data.foreach_set("color", full.ravel())
    mesh.update()
    return mesh


def _airy(material, thin=0.24, lift=1.35, through_share=0.55):
    """Seen from a room at noon a crown is a lighter, looser thing than close by: thin it, and let more light through."""
    tree = material.node_tree
    sheet = next((n for n in tree.nodes if n.type == "MIX_SHADER" and any(l.from_node.type == "BSDF_TRANSLUCENT" for i in n.inputs for l in i.links)), None)
    if sheet is None:
        return
    sheet.inputs[0].default_value = through_share
    for node in [n for n in tree.nodes if n.type in ("BSDF_PRINCIPLED", "BSDF_TRANSLUCENT")]:
        socket = node.inputs["Base Color" if node.type == "BSDF_PRINCIPLED" else "Color"]
        if socket.links:
            more = tree.nodes.new("ShaderNodeMix")
            more.data_type, more.blend_type = "RGBA", "MULTIPLY"
            more.inputs["Factor"].default_value = 1
            more.inputs["B"].default_value = (lift, lift, lift, 1)
            tree.links.new(socket.links[0].from_socket, more.inputs["A"])
            tree.links.new(more.outputs["Result"], socket)
    part, gone = tree.nodes.new("ShaderNodeNewGeometry"), tree.nodes.new("ShaderNodeMath")
    gone.operation, gone.inputs[1].default_value = "LESS_THAN", thin
    clear, cut = tree.nodes.new("ShaderNodeBsdfTransparent"), tree.nodes.new("ShaderNodeMixShader")
    tree.links.new(part.outputs["Random Per Island"], gone.inputs[0])
    tree.links.new(gone.outputs[0], cut.inputs[0])
    tree.links.new(sheet.outputs[0], cut.inputs[1])
    tree.links.new(clear.outputs[0], cut.inputs[2])
    tree.links.new(cut.outputs[0], tree.nodes["Material Output"].inputs["Surface"])


def _grown(folder):
    """linden, plane and spruce from world/blender/shared_trees.py: mesh, crown radius and height of each."""
    found = {}
    for kind in ("linden", "plane", "spruce"):
        path = os.path.join(folder, f"{kind}-near.blend")
        if not os.path.exists(path):
            continue
        with bpy.data.libraries.load(path) as (source, target):
            target.objects = [name for name in source.objects if name == f"{kind}-near"]
        for obj in target.objects:
            box = np.array(obj.bound_box)
            for material in obj.data.materials:
                _airy(material)
            found[kind] = (obj.data, float(np.ptp(box[:, :2], axis=0).mean() / 2), float(box[:, 2].max()))
    return found


def plant(rows, seed=3, shared=None, near=190.0):
    """rows: x, y, ground, height, crown radius, r, g, b. One object per tree, meshes shared.

    `shared` is the folder of the grown trees; they stand within `near` metres of the plot.
    """
    grown = _grown(shared) if shared else {}
    rng = np.random.default_rng(seed)
    leaf, bark = leaf_material(), _bark()
    shapes = {"round": (4.0, 9.0), "tall": (5.0, 16.0), "column": (2.2, 15.0), "conifer": (3.2, 16.0)}
    meshes = {}
    for kind, (size, height) in shapes.items():
        meshes[kind] = [_mesh(kind, 10 * n + len(kind), size, height) for n in range(3)]
        for mesh in meshes[kind]:
            mesh.materials.append(leaf)
            mesh.materials.append(bark)
    home = bpy.data.collections.new("trees")
    bpy.context.scene.collection.children.link(home)
    for x, y, z, height, radius, r, g, b in rows:
        slim = height / max(radius, 0.4)
        blue = b / max(g, 1e-3)
        kind = "column" if slim > 5.2 else "conifer" if (slim > 3.4 and blue > 0.62) else "tall" if height > 11 else "round"
        known = {"round": "plane", "tall": "linden", "conifer": "spruce"}.get(kind)
        if known in grown and math.hypot(x, y) < near and height > 3.5:
            mesh, size, tall = grown[known]
        else:
            (size, tall), mesh = shapes[kind], meshes[kind][rng.integers(3)]
        obj = bpy.data.objects.new("tree", mesh)
        obj.location = (x, y, z - 0.1)
        obj.rotation_euler[2] = rng.uniform(0, 2 * math.pi)
        obj.scale = (radius / size, radius / size, height / tall)
        # High summer green, steered by what the aircraft saw.
        seen = np.clip(np.array([r, g, b]), 0.012, 0.3)
        green = np.array([0.105, 0.165, 0.046]) * rng.uniform(0.75, 1.2)
        colour = 0.45 * green + 0.55 * np.minimum(seen, [0.12, 0.175, 0.08])
        colour[1] = max(colour[1], colour[0] * 1.35)
        obj["leaf"] = [float(c) for c in colour]
        home.objects.link(obj)
