# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""Blender side of the country around the parcel: nested relief meshes, lake, sun and sky. Units are `scale` metres."""
import math
import os
import sys

import bpy
import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "blender"))
import lib  # noqa: E402,F401

HALF = {"wide": 250000, "alps": 75000, "mid": 24000, "near": 6000, "home": 1600}


def image_material(name, path, roughness=0.95):
    material = bpy.data.materials.new(name)
    material.use_nodes = True
    tree = material.node_tree
    shader = tree.nodes["Principled BSDF"]
    shader.inputs["Roughness"].default_value = roughness
    shader.inputs["Specular IOR Level"].default_value = 0.15
    texture = tree.nodes.new("ShaderNodeTexImage")
    texture.image = bpy.data.images.load(path)
    texture.extension = "EXTEND"
    tree.links.new(texture.outputs["Color"], shader.inputs["Base Color"])
    return material


def plain_material(name, colour, roughness=0.9):
    material = bpy.data.materials.new(name)
    material.use_nodes = True
    shader = material.node_tree.nodes["Principled BSDF"]
    shader.inputs["Base Color"].default_value = (*colour, 1)
    shader.inputs["Roughness"].default_value = roughness
    return material


def heightfield(folder, ring, scale, count, material=None, hole=0.0, sink=0.0):
    """A ring as a grid mesh of count x count points. `hole` metres (half width) in the middle are left out."""
    half = HALF[ring]
    h = np.load(os.path.join(folder, f"{ring}-h.npy"))
    size = h.shape[0]
    index = np.round(np.linspace(0, size - 1, count)).astype(int)
    if size / count > 1.9:
        k = int(round(size / count))
        h = h[: size // k * k, : size // k * k].reshape(size // k, k, size // k, k).mean((1, 3))
        index = np.round(np.linspace(0, h.shape[0] - 1, count)).astype(int)
    z = h[np.ix_(index, index)] - sink
    axis = -half + (index + 0.5) * 2 * half / h.shape[0]
    x, y = np.meshgrid(axis, -axis)
    vertices = np.stack([x, y, z], -1).reshape(-1, 3) / scale
    i = np.arange(count * count).reshape(count, count)
    quads = np.stack([i[1:, :-1], i[1:, 1:], i[:-1, 1:], i[:-1, :-1]], -1).reshape(-1, 4)
    if hole:
        mid = vertices[quads].mean(1) * scale
        quads = quads[(np.abs(mid[:, 0]) > hole) | (np.abs(mid[:, 1]) > hole)]
    mesh = bpy.data.meshes.new(ring)
    mesh.vertices.add(len(vertices))
    mesh.vertices.foreach_set("co", vertices.astype("f4").ravel())
    mesh.loops.add(quads.size)
    mesh.loops.foreach_set("vertex_index", quads.astype("i4").ravel())
    mesh.polygons.add(len(quads))
    mesh.polygons.foreach_set("loop_start", np.arange(0, quads.size, 4, dtype="i4"))
    mesh.polygons.foreach_set("use_smooth", np.ones(len(quads), bool))
    uv = mesh.uv_layers.new(name="UVMap")
    flat = vertices[quads.ravel()][:, :2] * scale
    uv.data.foreach_set("uv", ((flat + half) / (2 * half)).astype("f4").ravel())
    mesh.update()
    mesh.validate()
    obj = bpy.data.objects.new(ring, mesh)
    bpy.context.collection.objects.link(obj)
    mesh.materials.append(material or image_material(ring, os.path.join(folder, f"{ring}-c.png")))
    return obj


def sun(compass, elevation, strength, colour=(1, 1, 1), size=0.53):
    """Sun lamp shining from `compass` (building axes: 0 is +y, 90 is +x) and `elevation` degrees."""
    from mathutils import Vector
    a, e = math.radians(compass), math.radians(elevation)
    to_sun = Vector((math.sin(a) * math.cos(e), math.cos(a) * math.cos(e), math.sin(e)))
    data = bpy.data.lights.new("Sun", "SUN")
    data.energy, data.color, data.angle = strength, colour, math.radians(size)
    obj = bpy.data.objects.new("Sun", data)
    obj.rotation_euler = to_sun.to_track_quat("Z", "Y").to_euler()
    bpy.context.collection.objects.link(obj)
    return obj


def sky(compass, elevation, strength, disc=False, altitude=500, air=1.0, dust=1.0, ozone=1.0):
    """Physical sky. The sun of the sky model turns clockwise from +y, like a compass."""
    world = bpy.data.worlds.new("World")
    bpy.context.scene.world = world
    world.use_nodes = True
    tree = world.node_tree
    node = tree.nodes.new("ShaderNodeTexSky")
    node.sky_type = "NISHITA"
    node.sun_disc = disc
    node.sun_elevation = math.radians(elevation)
    node.sun_rotation = math.radians(compass)
    node.altitude = altitude
    node.air_density, node.dust_density, node.ozone_density = air, dust, ozone
    background = tree.nodes["Background"]
    background.inputs["Strength"].default_value = strength
    tree.links.new(node.outputs["Color"], background.inputs["Color"])
    return node
