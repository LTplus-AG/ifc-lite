# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""Large meshes for Blender straight from arrays."""
import bpy
import numpy as np


def grid_mesh(name, x0, y1, step, z, material, hole=0.0, keep=None, uv_half=None):
    """A height grid (rows north to south) as a smooth mesh."""
    rows, cols = z.shape
    x, y = np.meshgrid(x0 + (np.arange(cols) + 0.5) * step, y1 - (np.arange(rows) + 0.5) * step)
    vertices = np.stack([x, y, z], -1).reshape(-1, 3)
    i = np.arange(rows * cols).reshape(rows, cols)
    quads = np.stack([i[1:, :-1], i[1:, 1:], i[:-1, 1:], i[:-1, :-1]], -1).reshape(-1, 4)
    mid = vertices[quads].mean(1)
    good = np.ones(len(quads), bool) if keep is None else keep(mid[:, 0], mid[:, 1])
    if hole:
        good &= (np.abs(mid[:, 0]) > hole) | (np.abs(mid[:, 1]) > hole)
    quads = quads[good]
    mesh = bpy.data.meshes.new(name)
    mesh.vertices.add(len(vertices))
    mesh.vertices.foreach_set("co", vertices.astype("f4").ravel())
    mesh.loops.add(quads.size)
    mesh.loops.foreach_set("vertex_index", quads.astype("i4").ravel())
    mesh.polygons.add(len(quads))
    mesh.polygons.foreach_set("loop_start", np.arange(0, quads.size, 4, dtype="i4"))
    mesh.polygons.foreach_set("use_smooth", np.ones(len(quads), bool))
    half = uv_half or (cols * step / 2)
    uv = mesh.uv_layers.new(name="UVMap")
    uv.data.foreach_set("uv", ((vertices[quads.ravel()][:, :2] + half) / (2 * half)).astype("f4").ravel())
    mesh.update()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    mesh.materials.append(material)
    return obj


def triangles(name, tri, colour=None, uv=None, material=None):
    mesh = bpy.data.meshes.new(name)
    mesh.vertices.add(len(tri) * 3)
    mesh.vertices.foreach_set("co", tri.astype("f4").ravel())
    mesh.loops.add(len(tri) * 3)
    mesh.loops.foreach_set("vertex_index", np.arange(len(tri) * 3, dtype="i4"))
    mesh.polygons.add(len(tri))
    mesh.polygons.foreach_set("loop_start", np.arange(0, len(tri) * 3, 3, dtype="i4"))
    if colour is not None:
        layer = mesh.color_attributes.new("tone", "FLOAT_COLOR", "CORNER")
        full = np.ones((len(tri) * 3, 4), "f4")
        full[:, :3] = np.repeat(colour, 3, 0)
        layer.data.foreach_set("color", full.ravel())
    if uv is not None:
        mesh.uv_layers.new(name="UVMap").data.foreach_set("uv", uv.astype("f4").ravel())
    mesh.update()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    mesh.materials.append(material)
    return obj
