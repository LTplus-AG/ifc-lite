# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""A small expression layer over Blender's shader nodes, and the CC0 texture cache the materials draw from."""
import json
import os
import urllib.request

import bpy

CACHE = os.environ.get("WORLD_CACHE") or os.path.join(os.path.expanduser("~"), ".cache", "ifclite-world")
AGENT = {"User-Agent": "world-assets/1.0"}


def fetch(url, name):
    """Downloads once into the cache and returns the local path."""
    path = os.path.join(CACHE, name)
    if not os.path.exists(path) or os.path.getsize(path) == 0:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with urllib.request.urlopen(urllib.request.Request(url, headers=AGENT), timeout=120) as response:
            data = response.read()
        with open(path + ".part", "wb") as f:
            f.write(data)
        os.replace(path + ".part", path)
    return path


def polyhaven(asset, channel="Diffuse", res="2k", ext="jpg"):
    """Path of one map of a Poly Haven texture or HDRI (CC0)."""
    listing = fetch(f"https://api.polyhaven.com/files/{asset}", f"polyhaven/{asset}.json")
    with open(listing, encoding="utf8") as f:
        files = json.load(f)
    url = files[channel][res][ext]["url"]
    return fetch(url, "polyhaven/" + url.rsplit("/", 1)[1])


class Graph:
    """Builds a material as expressions: numbers and sockets mix freely, every method returns a socket."""

    def __init__(self, name):
        self.material = bpy.data.materials.new(name)
        self.material.use_nodes = True
        self.tree = self.material.node_tree
        self.bsdf = self.tree.nodes["Principled BSDF"]
        geometry = self.tree.nodes.new("ShaderNodeNewGeometry")
        self.position, self.normal = geometry.outputs["Position"], geometry.outputs["True Normal"]
        self.x, self.y, self.z = self.split(self.position)
        self.nx, self.ny, self.nz = self.split(self.normal)
        # Runs along a wall whichever way it faces.
        self.along = self.mix(self.math("GREATER_THAN", self.math("ABSOLUTE", self.nx), 0.7), self.x, self.y)
        self.upright = self.math("LESS_THAN", self.math("ABSOLUTE", self.nz), 0.5)

    def put(self, socket, value):
        if isinstance(value, bpy.types.NodeSocket):
            self.tree.links.new(value, socket)
        elif hasattr(socket.default_value, "__len__"):
            values = tuple(value) if hasattr(value, "__len__") else (value,) * 3
            socket.default_value = values + (1.0,) if len(socket.default_value) == 4 and len(values) == 3 else values
        else:
            socket.default_value = value

    def set(self, name, value):
        self.put(self.bsdf.inputs[name], value)

    def math(self, op, a, b=0.0, c=0.0, clamp=False):
        node = self.tree.nodes.new("ShaderNodeMath")
        node.operation, node.use_clamp = op, clamp
        for i, v in enumerate((a, b, c)):
            self.put(node.inputs[i], v)
        return node.outputs[0]

    def add(self, a, b):
        return self.math("ADD", a, b)

    def mul(self, a, b):
        return self.math("MULTIPLY", a, b)

    def split(self, v):
        node = self.tree.nodes.new("ShaderNodeSeparateXYZ")
        self.put(node.inputs[0], v)
        return node.outputs

    def join(self, x, y, z):
        node = self.tree.nodes.new("ShaderNodeCombineXYZ")
        for i, v in enumerate((x, y, z)):
            self.put(node.inputs[i], v)
        return node.outputs[0]

    def mix(self, t, a, b):
        """Linear blend of two numbers."""
        node = self.tree.nodes.new("ShaderNodeMix")
        self.put(node.inputs[0], t)
        self.put(node.inputs[2], a)
        self.put(node.inputs[3], b)
        return node.outputs[0]

    def blend(self, t, a, b, mode="MIX"):
        """Blend of two colours."""
        node = self.tree.nodes.new("ShaderNodeMix")
        node.data_type, node.blend_type = "RGBA", mode
        self.put(node.inputs[0], t)
        self.put(node.inputs[6], a)
        self.put(node.inputs[7], b)
        return node.outputs[2]

    def tint(self, colour, factor):
        """Multiplies a colour by a number."""
        return self.blend(1.0, colour, self.join(factor, factor, factor), "MULTIPLY")

    def ramp(self, v, lo, hi, to_lo=0.0, to_hi=1.0):
        node = self.tree.nodes.new("ShaderNodeMapRange")
        node.interpolation_type = "SMOOTHSTEP"
        for i, value in enumerate((v, lo, hi, to_lo, to_hi)):
            self.put(node.inputs[i], value)
        return node.outputs[0]

    def noise(self, scale, detail=4.0, rough=0.55, at=None):
        """Fractal noise around 0.5; `scale` is a number or per-axis frequencies in 1/m."""
        node = self.tree.nodes.new("ShaderNodeTexNoise")
        vec = self.tree.nodes.new("ShaderNodeVectorMath")
        vec.operation = "MULTIPLY"
        self.put(vec.inputs[0], at if at is not None else self.position)
        self.put(vec.inputs[1], scale)
        self.tree.links.new(vec.outputs[0], node.inputs["Vector"])
        node.inputs["Scale"].default_value = 1.0
        node.inputs["Detail"].default_value = detail
        node.inputs["Roughness"].default_value = rough
        return node.outputs["Fac"]

    def random(self, *seeds):
        """A stable random number per whole-number seed."""
        node = self.tree.nodes.new("ShaderNodeTexWhiteNoise")
        self.put(node.inputs["Vector"], self.join(*(list(seeds) + [0.0, 0.0])[:3]))
        return node.outputs["Value"]

    def cell(self, v, width):
        """Index of the strip of `width` that holds v, and the distance to its nearest edge, in metres."""
        scaled = self.math("DIVIDE", v, width)
        index = self.math("FLOOR", scaled)
        frac = self.math("SUBTRACT", scaled, index)
        edge = self.mul(self.math("MINIMUM", frac, self.math("SUBTRACT", 1.0, frac)), width)
        return index, edge

    def image(self, path, scale, data=False, at=None, blend=0.15):
        """A tiling photograph, box-projected in world metres; `scale` is the tile's size."""
        node = self.tree.nodes.new("ShaderNodeTexImage")
        node.image = bpy.data.images.load(path, check_existing=True)
        if data:
            node.image.colorspace_settings.name = "Non-Color"
        node.projection, node.projection_blend = "BOX", blend
        vec = self.tree.nodes.new("ShaderNodeVectorMath")
        vec.operation = "MULTIPLY"
        self.put(vec.inputs[0], at if at is not None else self.position)
        self.put(vec.inputs[1], 1.0 / scale)
        self.tree.links.new(vec.outputs[0], node.inputs["Vector"])
        return node.outputs["Color"]

    def grade(self, colour, value=1.0, saturation=1.0, hue=0.5):
        node = self.tree.nodes.new("ShaderNodeHueSaturation")
        for name, v in (("Hue", hue), ("Saturation", saturation), ("Value", value), ("Color", colour)):
            self.put(node.inputs[name], v)
        return node.outputs[0]

    def bump(self, height, distance=0.002, strength=1.0):
        """Relief from a height in 0..1 worth `distance` metres."""
        node = self.tree.nodes.new("ShaderNodeBump")
        node.inputs["Distance"].default_value = distance
        node.inputs["Strength"].default_value = strength
        self.put(node.inputs["Height"], height)
        self.put(self.bsdf.inputs["Normal"], node.outputs[0])


def polyhaven_model(asset, res="1k"):
    """One mesh holding a whole Poly Haven model (CC0), textures packed by reference. Cached per session."""
    known = bpy.data.meshes.get(f"ph {asset}")
    if known:
        return known
    listing = fetch(f"https://api.polyhaven.com/files/{asset}", f"polyhaven/{asset}.json")
    with open(listing, encoding="utf8") as f:
        entry = json.load(f)["blend"][res]["blend"]
    path = fetch(entry["url"], f"polyhaven/{asset}/{asset}_{res}.blend")
    for name, item in entry.get("include", {}).items():
        fetch(item["url"], f"polyhaven/{asset}/{name}")
    with bpy.data.libraries.load(path, link=False) as (source, target):
        target.objects = source.objects
    meshes = [o for o in target.objects if o and o.type == "MESH"]
    bpy.ops.object.select_all(action="DESELECT")
    for obj in meshes:
        bpy.context.scene.collection.objects.link(obj)
    bpy.context.view_layer.update()
    for obj in meshes:
        obj.hide_viewport = obj.hide_render = False
        obj.hide_set(False)
        obj.select_set(True)
    bpy.context.view_layer.objects.active = meshes[0]
    bpy.ops.object.make_single_user(object=True, obdata=True)
    bpy.ops.object.convert(target="MESH")
    if len(meshes) > 1:
        bpy.ops.object.join()
    whole = bpy.context.view_layer.objects.active
    bpy.ops.object.parent_clear(type="CLEAR_KEEP_TRANSFORM")
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    mesh = whole.data
    mesh.name = f"ph {asset}"
    mesh.use_fake_user = True
    bpy.data.objects.remove(whole)
    return mesh
