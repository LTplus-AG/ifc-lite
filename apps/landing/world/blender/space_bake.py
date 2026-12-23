# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""Turns a finished scene into what the page draws: merged groups, one picture of the light on each.

Light is baked with colour and with reflections as the rest camera sees them, so the live picture equals the path-traced
plate at rest. The page adds only the change in reflection when the camera moves (levels/space/baked.ts).
"""
import json
import math
import os
import time

import bmesh
import bpy
from bpy_extras import mesh_utils
from mathutils import Vector
from mathutils.bvhtree import BVHTree

import lib
import space_ifc
import space_light

EPS = 0.004
BOTH = "seen from both sides"


def realise(obj):
    """Plain mesh in world space, modifiers applied."""
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    if obj.data.users > 1:
        obj.data = obj.data.copy()
    for mod in list(obj.modifiers):
        bpy.ops.object.modifier_apply(modifier=mod.name)
    obj.data.transform(obj.matrix_world)
    obj.matrix_world.identity()


def decimate(obj, faces, flat=False):
    """Reduces heavy imported models; small ones pass through. `flat` things first lose the cuts inside their planes."""
    before = len(obj.data.polygons)
    if flat:
        bm = bmesh.new()
        bm.from_mesh(obj.data)
        bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=0.00005)
        bmesh.ops.dissolve_limit(bm, angle_limit=math.radians(1.5), verts=bm.verts, edges=bm.edges)
        bmesh.ops.triangulate(bm, faces=bm.faces)
        bm.to_mesh(obj.data)
        bm.free()
        print(f"[bake] {obj.name}: {before} -> {len(obj.data.polygons)} faces without its plane cuts")
        before = len(obj.data.polygons)
    if len(obj.data.polygons) <= faces:
        return
    mod = obj.modifiers.new("Reduce", "DECIMATE")
    mod.ratio = faces / before
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.modifier_apply(modifier=mod.name)
    print(f"[bake] {obj.name}: {before} -> {len(obj.data.polygons)} faces")


def tree_of(objects):
    verts, faces = [], []
    for obj in objects:
        base = len(verts)
        verts += [v.co.copy() for v in obj.data.vertices]
        faces += [[base + i for i in p.vertices] for p in obj.data.polygons]
    return BVHTree.FromPolygons(verts, faces, epsilon=0.0)


def _open(bm):
    """Indices of the faces that belong to a sheet: a connected piece with a free edge somewhere. Solids are not in it."""
    found, done = set(), set()
    for start in bm.faces:
        if start.index in done:
            continue
        piece, todo, free = {start.index}, [start], False
        while todo:
            for edge in todo.pop().edges:
                free = free or len(edge.link_faces) == 1
                for face in edge.link_faces:
                    if face.index not in piece:
                        piece.add(face.index)
                        todo.append(face)
        done |= piece
        if free:
            found |= piece
    return found


def uncover(objects, gap=0.002):
    """Deletes faces that lie within `gap` behind another face looking the same way, which would flicker on the page. Of two in
    one plane the smaller goes. No ghost stays: what covers them already blocks the light."""
    tree, owner = tree_of(objects), []
    for obj in objects:
        owner += [p.area for p in obj.data.polygons]
    first, lost = 0, 0
    for obj in objects:
        bm = bmesh.new()
        bm.from_mesh(obj.data)
        bm.faces.ensure_lookup_table()
        count, drop = len(bm.faces), []
        for f in bm.faces:
            me, mid = (f.calc_area(), first + f.index), f.calc_center_median()

            def hidden(p):
                for at, normal, index, _ in tree.find_nearest_range(p, gap):
                    up = (at - p).dot(f.normal)
                    if index == me[1] or normal.dot(f.normal) < 0.999 or up < -2e-5 or (at - p - f.normal * up).length > 1e-4:
                        continue
                    if up > 2e-5 or (owner[index], index) > (owner[me[1]], me[1]):
                        return True
                return False

            if all(hidden(p) for p in [mid, *(mid.lerp(v.co, 0.9) for v in f.verts)]):
                drop.append(f)
        bmesh.ops.delete(bm, geom=drop, context="FACES")
        bm.to_mesh(obj.data)
        bm.free()
        first, lost = first + count, lost + len(drop)
    print(f"[bake] {lost} covered faces removed")
    return [o for o in objects if o.data.polygons]


def cull(obj, tree, eyes, solid=False, where=None):
    """Moves faces that no eye sees to a ghost, which stays in the scene to block and bounce light while baking, so no
    surface is ever there twice. Only loose sheets count from both sides, and none of a `solid` thing or an element of the
    file; `where` says which places the page draws at all. A sheet seen from both sides is marked for `ship`."""
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    both = bm.faces.layers.int.new(BOTH)
    bm.verts.ensure_lookup_table()
    bm.faces.index_update()
    seen_verts, gone = set(), []
    sheets = set() if solid or obj.get("expressId") else _open(bm)
    for f in bm.faces:
        mid = f.calc_center_median()
        spots = [mid] + [mid.lerp(v.co, 0.86) for v in f.verts[:8]]
        if f.calc_area() > 0.02:
            spots += [mid.lerp(v.co, 0.45) for v in f.verts[:8]]
        seen = front = back = False
        for eye in eyes:
            if f.index not in sheets and (eye - mid).dot(f.normal) <= 0:
                continue
            for p in spots:
                ray = p - eye
                reach = ray.length
                hit = tree.ray_cast(eye, ray / reach, reach - EPS)
                if hit[0] is None:
                    if (eye - mid).dot(f.normal) > 0:
                        seen = front = True
                    elif tree.ray_cast(eye, ray / reach, reach - 0.0003)[0] is None:
                        seen = back = True  # Really from behind, not through the wall of a cup.
                    else:
                        continue
                    break
            if front and (back or f.index not in sheets):
                break
        if seen:
            seen_verts.update(v.index for v in f.verts)
            f[both] = front and back
            if not front:
                # Open sheets may lie face down; the bake lights the side the normal points to.
                f.normal_flip()
        else:
            gone.append(f)
            f[both] = f.index in sheets  # If it stays as a neighbour, no eye told which way it should look.
    # One ring of neighbours stays, so nothing opens up between the eyes we tested.
    drop = [f for f in gone if not any(v.index in seen_verts for v in f.verts)] if len(bm.faces) > 200 else gone
    if where:
        drop = list({*drop, *(f for f in bm.faces if not where(f.calc_center_median()))})
    before = len(bm.faces)
    ghost(obj, bm, drop)
    after = len(bm.faces)
    bm.to_mesh(obj.data)
    bm.free()
    return before, after


def ghost(obj, bm, faces):
    """Takes `faces` out of `bm` (a mesh of `obj`) into an object of their own that the page never gets."""
    if not faces:
        return None
    rest = bm.copy()
    rest.faces.index_update()
    gone = {f.index for f in faces}
    bmesh.ops.delete(rest, geom=[f for f in rest.faces if f.index not in gone], context="FACES")
    twin = obj.copy()
    twin.data = obj.data.copy()
    rest.to_mesh(twin.data)
    rest.free()
    twin.name = f"Ghost {obj.name}"
    bpy.context.collection.objects.link(twin)
    bmesh.ops.delete(bm, geom=faces, context="FACES")
    return twin


def merge(name, objects, ids):
    """Joins objects and remembers, per vertex, which IFC element each came from (attribute _PART)."""
    for obj in objects:
        numbers = [float(ids.setdefault(i, len(ids))) for i in space_ifc.ids_of(obj)]
        attr = obj.data.attributes.get("_PART") or obj.data.attributes.new("_PART", "FLOAT", "POINT")
        attr.data.foreach_set("value", numbers)
        while len(obj.data.uv_layers) > 1:
            obj.data.uv_layers.remove(obj.data.uv_layers[-1])
        if obj.data.uv_layers:
            obj.data.uv_layers[0].name = "UVMap"
        else:
            obj.data.uv_layers.new(name="UVMap")
    bpy.ops.object.select_all(action="DESELECT")
    for obj in objects:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = objects[0]
    if len(objects) > 1:
        bpy.ops.object.join()
    out = bpy.context.object
    out.name = out.data.name = name
    for key in list(out.keys()):
        del out[key]
    return out


def unwrap(obj, eyes, size, angle=62, gap=3, power=1.0, own=None):
    """Atlas UVs with more texels where the camera comes close. `size` is (width, height) in pixels. `own` may replace some."""
    mesh = obj.data
    layer = mesh.uv_layers.get("Lightmap") or mesh.uv_layers.new(name="Lightmap")
    mesh.uv_layers.active = layer
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(angle_limit=math.radians(angle), island_margin=0.0, scale_to_bounds=False)
    if own:
        bpy.ops.object.mode_set(mode="OBJECT")
        own(mesh)
        bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.uv.select_all(action="SELECT")
    bpy.ops.uv.average_islands_scale()
    bpy.ops.object.mode_set(mode="OBJECT")
    layer = mesh.uv_layers["Lightmap"]
    if power:
        for island in mesh_utils.mesh_linked_uv_islands(mesh):
            loops = [i for p in island for i in mesh.polygons[p].loop_indices]
            points = [mesh.vertices[mesh.loops[i].vertex_index].co for i in loops[:: max(1, len(loops) // 24)]]
            near = min((p - e).length for p in points for e in eyes[:: max(1, len(eyes) // 10)])
            k = (1.0 / max(0.35, near)) ** power
            mid = sum((layer.data[i].uv for i in loops), Vector((0, 0))) / len(loops)
            for i in loops:
                layer.data[i].uv = mid + (layer.data[i].uv - mid) * k
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.uv.select_all(action="SELECT")
    bpy.ops.uv.pack_islands(rotate=True, margin_method="FRACTION", margin=gap / max(size), shape_method="CONCAVE" if len(mesh.polygons) < 60000 else "AABB")
    bpy.ops.object.mode_set(mode="OBJECT")


def bake(obj, path, size, samples, camera, kind="COMBINED"):
    """Bakes to a linear EXR, scene-linear, with what `camera` sees in every glossy surface."""
    start = time.time()
    scene = bpy.context.scene
    scene.camera = camera
    image = bpy.data.images.new(os.path.basename(path), size[0], size[1], alpha=False, float_buffer=True, is_data=True)
    image.generated_color = (0, 0, 0, 1)
    nodes = []
    for mat in {s.material for s in obj.material_slots if s.material}:
        node = mat.node_tree.nodes.new("ShaderNodeTexImage")
        node.image = image
        mat.node_tree.nodes.active = node
        nodes.append((mat.node_tree, node))
    obj.data.uv_layers.active = obj.data.uv_layers["Lightmap"]
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    keep = scene.cycles.samples
    scene.cycles.samples = samples
    scene.render.bake.view_from = "ACTIVE_CAMERA"
    scene.render.bake.use_pass_direct = scene.render.bake.use_pass_indirect = True
    passes = {"pass_filter": {"EMIT", "DIRECT", "INDIRECT", "COLOR", "DIFFUSE", "GLOSSY", "TRANSMISSION"}} if kind == "COMBINED" else {}
    bpy.ops.object.bake(type=kind, margin=6, margin_type="EXTEND", use_clear=True, **passes)
    scene.cycles.samples = keep
    for tree, node in nodes:
        tree.nodes.remove(node)
    image.filepath_raw, image.file_format = path, "OPEN_EXR"
    image.save()
    print(f"[bake] {obj.name} {size} {len(obj.data.polygons)} faces, {time.time() - start:.1f}s -> {os.path.basename(path)}")


def _backs(mesh):
    """Gives every marked sheet a second face the other way round, with the same light. The page draws front sides only: a thin
    thing drawn from both sides would flicker against its own back."""
    bm = bmesh.new()
    bm.from_mesh(mesh)
    both = bm.faces.layers.int.get(BOTH)
    if both:
        sheets = [f for f in bm.faces if f[both]]
        if sheets:
            made = bmesh.ops.duplicate(bm, geom=sheets)["geom"]
            bmesh.ops.reverse_faces(bm, faces=[g for g in made if isinstance(g, bmesh.types.BMFace)])
        print(f"[bake] {mesh.name}: {len(sheets)} faces get a back")
        bm.faces.layers.int.remove(both)
        bm.to_mesh(mesh)
    bm.free()


def ship(obj):
    """Leaves only what the page needs: atlas UVs as the first set, one plain material named after the group."""
    mesh = obj.data
    _backs(mesh)
    for layer in [l.name for l in mesh.uv_layers if l.name != "Lightmap"]:
        mesh.uv_layers.remove(mesh.uv_layers[layer])
    mesh.materials.clear()
    mesh.materials.append(bpy.data.materials.new(obj.name))
    for p in mesh.polygons:
        p.material_index = 0


def panorama(path, spot, size=(2048, 1024), samples=256, hide=()):
    """Scene-linear equirectangular view from `spot`: +X IFC in the middle of the picture is north, as three expects."""
    scene = bpy.context.scene
    data = bpy.data.cameras.new("Probe")
    data.type = "PANO"
    data.panorama_type = "EQUIRECTANGULAR"
    cam = bpy.data.objects.new("Probe", data)
    cam.location = spot
    cam.rotation_euler = (math.pi / 2, 0, -math.pi / 2)
    data.clip_start = 0.01
    scene.collection.objects.link(cam)
    for obj in hide:
        obj.hide_render = True
    before, scene.camera = scene.camera, cam
    scene.render.resolution_x, scene.render.resolution_y, scene.render.resolution_percentage = size[0], size[1], 100
    scene.cycles.samples = samples
    settings = scene.render.image_settings
    settings.file_format, settings.color_mode, settings.color_depth = "OPEN_EXR", "RGB", "16"
    scene.render.filepath = path
    bpy.ops.render.render(write_still=True)
    settings.file_format, settings.color_depth = "PNG", "8"
    for obj in hide:
        obj.hide_render = False
    scene.camera = before
    bpy.data.objects.remove(cam)
    print(f"[bake] panorama {size} -> {os.path.basename(path)}")


def export(path, objects):
    bpy.ops.object.select_all(action="DESELECT")
    for obj in objects:
        obj.select_set(True)
    bpy.ops.export_scene.gltf(
        filepath=path, export_format="GLB", use_selection=True, export_yup=True, export_apply=False, export_extras=True,
        export_attributes=True, export_normals=True, export_materials="EXPORT", export_animations=False, export_image_format="NONE")
    print(f"[bake] {os.path.basename(path)} {os.path.getsize(path) / 1e6:.2f} MB")


def stage(out, stop, made, report, more=()):
    """Geometry is final: keeps the scene for the light jobs, then writes what the page downloads."""
    bpy.ops.file.make_paths_absolute()
    bpy.ops.wm.save_as_mainfile(filepath=os.path.join(out, f"{stop}-stage.blend"), compress=True)
    for obj in made:
        ship(obj)
    export(os.path.join(out, f"{stop}-raw.glb"), [*made, *more])
    with open(os.path.join(out, f"{stop}-bake.json"), "w", encoding="utf8") as f:
        json.dump(report, f)
    print(f"[{stop}]", {k: v["faces"] for k, v in report["groups"].items()})


def light(work, stop, samples, panoramas):
    """Bakes what is missing or older than the stage or the view outside, so a job that ran out of time goes on where it stopped."""
    out = os.path.join(work, "out")
    lib.reset()
    blend = os.path.join(out, f"{stop}-stage.blend")
    bpy.ops.wm.open_mainfile(filepath=blend)
    space_light.refresh(work, close=stop == "node")
    # This close, lake light mirrored off a washer's rim draws a hard white ring on the plate; bolt.py leaves it out too.
    bpy.context.scene.cycles.caustics_reflective = stop != "node"
    pano = os.path.join(work, "..", "city", "context-pano.exr")
    since = max(os.path.getmtime(p) for p in (blend, pano) if os.path.exists(p))
    with open(os.path.join(out, f"{stop}-bake.json"), encoding="utf8") as f:
        groups = json.load(f)["groups"]

    def todo(name):
        path = os.path.join(out, f"{stop}-{name}.exr")
        return None if os.path.exists(path) and os.path.getmtime(path) > since else path

    camera = bpy.context.scene.camera
    for name, group in groups.items():
        path = todo(name)
        if path:
            bake(bpy.data.objects[name], path, group["size"], samples, camera)
    for name, spot, size, count, hidden in panoramas:
        path = todo(name)
        if path:
            panorama(path, Vector(spot or camera.location), size, count, [o for o in bpy.data.objects if o.type == "MESH" and hidden(o)])


__all__ = ["stage", "light", "realise", "decimate", "tree_of", "cull", "merge", "unwrap", "bake", "ship", "panorama", "export", "lib"]
