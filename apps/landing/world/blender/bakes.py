# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""Bakes finished light, colour included, as seen from one camera: the page only looks it up.

`lib.bake_lightmap` stores pure light for surfaces with a close-up texture. A whole building at forty metres has no
use for that: its joints and stains fit the atlas, and gloss on metal is only right from where the visitor stands.
"""
import os
import time

import bmesh
import bpy
import numpy as np


def solo(obj):
    bpy.ops.object.select_all(action="DESELECT")
    obj.hide_set(False)
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj


def atlas_uv(obj, density, margin=0.0006):
    """Unwraps flat pieces and packs them. `density(centre, normal)` weights each face's share of the atlas."""
    start = time.time()
    mesh = obj.data
    layer = mesh.uv_layers.get("Lightmap") or mesh.uv_layers.new(name="Lightmap")
    mesh.uv_layers.active = layer
    solo(obj)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(angle_limit=1.15, island_margin=0.0, scale_to_bounds=False, correct_aspect=False)
    bpy.ops.object.mode_set(mode="OBJECT")
    uv = mesh.uv_layers["Lightmap"].data
    # Smart projection does not keep areas comparable across a mesh this mixed: set each face group's scale from its size.
    for poly in mesh.polygons:
        weight = density(poly.center, poly.normal)
        if weight != 1.0:
            for i in poly.loop_indices:
                uv[i].uv = uv[i].uv * weight
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.select_all(action="SELECT")
    bpy.ops.uv.pack_islands(rotate=True, rotate_method="AXIS_ALIGNED", margin_method="ADD", margin=margin, shape_method="CONCAVE")
    bpy.ops.object.mode_set(mode="OBJECT")
    uv = mesh.uv_layers["Lightmap"].data  # Edit mode replaced the data; the old reference points nowhere.
    used = sum(_area([uv[i].uv for i in p.loop_indices]) for p in mesh.polygons)
    real = sum(p.area for p in mesh.polygons)
    print(f"[bakes] uv {obj.name}: atlas {used:.0%} full, {(used / max(real, 1e-6)) ** 0.5 * 4096:.0f} texels/m at 4096 ({time.time() - start:.0f}s)")


def _area(points):
    return abs(sum(a.x * b.y - b.x * a.y for a, b in zip(points, points[1:] + points[:1]))) / 2


def _settings(samples, camera):
    scene = bpy.context.scene
    scene.camera = camera
    scene.cycles.samples = samples
    bake = scene.render.bake
    bake.view_from = "ACTIVE_CAMERA" if camera else "ABOVE_SURFACE"
    bake.use_pass_direct = bake.use_pass_indirect = bake.use_pass_diffuse = bake.use_pass_glossy = True
    bake.use_pass_transmission = bake.use_pass_emit = True
    return bake


def to_atlas(obj, path, size, samples, camera):
    start = time.time()
    _settings(samples, camera)
    image = bpy.data.images.new(os.path.basename(path), size, size, alpha=False, float_buffer=True, is_data=True)  # Otherwise saving encodes it.
    nodes = []
    for material in {s.material for s in obj.material_slots}:
        node = material.node_tree.nodes.new("ShaderNodeTexImage")
        node.image = image
        material.node_tree.nodes.active = node
        nodes.append((material.node_tree, node))
    obj.data.uv_layers.active = obj.data.uv_layers["Lightmap"]
    solo(obj)
    bpy.ops.object.bake(type="COMBINED", margin=6, use_clear=True, target="IMAGE_TEXTURES")
    for tree, node in nodes:
        tree.nodes.remove(node)
    image.filepath_raw, image.file_format = path, "OPEN_EXR"
    image.save()
    print(f"[bakes] {obj.name} {size}px@{samples} {time.time() - start:.0f}s")


def to_vertices(obj, samples, camera):
    """Leaves the light in the point attribute `_LIGHT`, linear."""
    start = time.time()
    _settings(samples, camera)
    mesh = obj.data
    colour = mesh.color_attributes.new("bake", "FLOAT_COLOR", "POINT")
    mesh.color_attributes.active_color = colour
    solo(obj)
    bpy.ops.object.bake(type="COMBINED", target="VERTEX_COLORS")
    n = len(mesh.vertices)
    values = [0.0] * (n * 4)
    mesh.color_attributes["bake"].data.foreach_get("color", values)
    flat = [v for i in range(n) for v in values[i * 4:i * 4 + 3]]
    light = mesh.attributes.new("_LIGHT", "FLOAT_VECTOR", "POINT")
    light.data.foreach_set("vector", flat)
    mesh.color_attributes.remove(mesh.color_attributes["bake"])
    print(f"[bakes] {obj.name} {n} vertices@{samples} {time.time() - start:.0f}s")


def _mended(closed, opened):
    """Light of the whole house, and of the parted one where a storey above lies flat on the surface and leaves it black."""
    a, b = closed.max(-1), opened.max(-1)
    covered = np.clip((0.012 - a / np.maximum(b, 1e-4)) / 0.008, 0, 1)[..., None]
    return closed + (opened * 0.4 - closed) * covered


def mend_atlas(path, opened):
    """Fills what is covered in the picture at `path` from a smaller one of the parted house."""
    pictures = []
    for name in (path, opened):
        image = bpy.data.images.load(name)
        image.colorspace_settings.name = "Non-Color"
        flat = np.empty(image.size[0] * image.size[1] * image.channels, "f4")
        image.pixels.foreach_get(flat)
        pictures.append((image, flat.reshape(image.size[1], image.size[0], image.channels)))
    (image, whole), (_, small) = pictures
    fine = whole.shape[0] // small.shape[0]
    whole[..., :3] = _mended(whole[..., :3], small.repeat(fine, 0).repeat(fine, 1)[..., :3])
    image.pixels.foreach_set(whole.ravel())
    image.filepath_raw, image.file_format = path, "OPEN_EXR"
    image.save()


def mend_vertices(obj, samples, camera, apart):
    """`to_vertices` once whole and once parted; `apart(distance)` moves the storeys."""
    taken = []
    for distance, share in ((0.0, 1.0), (30.0, 0.5)):
        apart(distance)
        to_vertices(obj, max(8, round(samples * share)), camera)
        light = np.empty(len(obj.data.vertices) * 3, "f4")
        obj.data.attributes["_LIGHT"].data.foreach_get("vector", light)
        taken.append(light.reshape(-1, 3))
        apart(-distance)
        if not distance:
            obj.data.attributes.remove(obj.data.attributes["_LIGHT"])
    obj.data.attributes["_LIGHT"].data.foreach_set("vector", _mended(*taken).ravel())


def plain(obj):
    """Takes the UVs of the pictures away, which are in the light by now."""
    for layer in [u for u in obj.data.uv_layers if u.name != "Lightmap"]:
        obj.data.uv_layers.remove(layer)


def export(path, objects):
    """GLB with positions, the lightmap UVs and the underscore attributes; materials are the page's business."""
    for obj in objects:
        while len(obj.data.materials) > 1:
            obj.data.materials.pop()
        obj.data.polygons.foreach_set("material_index", [0] * len(obj.data.polygons))
        plain = bpy.data.materials.get(f"page {obj.name}") or bpy.data.materials.new(f"page {obj.name}")
        obj.data.materials.clear()
        obj.data.materials.append(plain)
    bpy.ops.object.select_all(action="DESELECT")
    for obj in objects:
        obj.hide_set(False)
        obj.select_set(True)
    bpy.ops.export_scene.gltf(filepath=path, export_format="GLB", use_selection=True, export_yup=True, export_apply=False,
                              export_attributes=True, export_normals=False, export_animations=False, export_extras=True)
    print(f"[bakes] {path} {os.path.getsize(path) / 1e6:.2f} MB")


def above(obj, level):
    """Cuts off what lies below a height."""
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.transform(obj.matrix_world)
    bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], plane_co=(0, 0, level), plane_no=(0, 0, 1), clear_inner=True)
    bm.transform(obj.matrix_world.inverted())
    bm.to_mesh(obj.data)
    bm.free()
