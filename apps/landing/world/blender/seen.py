# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""Which faces does a visitor ever see? Renders face numbers from poses along the route and collects them."""
import hashlib
import os
import tempfile
import time

import bpy
import numpy as np

import lib

SHEER = ("voile",)
WIDTH, HEIGHT = 3840, 2160


def rise(lift, part):
    """How far a storey has left, as `raise()` in src/world/levels/building/materials.ts."""
    if not part:
        return 0.0
    part = max(part, 2)
    own = min(1.0, max(0.0, lift * 1.75 - (4 - part) * 0.25))
    return own * own * (22 + part * 6)


def _numbers():
    material = bpy.data.materials.new("face numbers")
    material.use_nodes = True
    tree = material.node_tree
    tree.nodes.clear()
    number, side, join, glow, out = (tree.nodes.new(k) for k in ("ShaderNodeAttribute", "ShaderNodeNewGeometry", "ShaderNodeCombineColor", "ShaderNodeEmission", "ShaderNodeOutputMaterial"))
    number.attribute_name = "number"
    tree.links.new(number.outputs["Fac"], join.inputs[0])
    tree.links.new(side.outputs["Backfacing"], join.inputs[1])
    tree.links.new(join.outputs[0], glow.inputs[0])
    tree.links.new(glow.outputs[0], out.inputs["Surface"])
    return material


def _stage(bm, materials):
    """A scene of its own with one object for each part that moves, solid and sheer apart; glass is left out."""
    scene = bpy.data.scenes.new("face numbers")
    scene.render.engine = "CYCLES"
    scene.cycles.device = bpy.context.scene.cycles.device
    scene.cycles.samples, scene.cycles.use_denoising, scene.cycles.use_adaptive_sampling = 1, False, False
    scene.cycles.pixel_filter_type, scene.cycles.filter_width, scene.cycles.max_bounces = "BOX", 0.01, 0
    scene.render.use_persistent_data = True
    scene.render.resolution_x, scene.render.resolution_y, scene.render.resolution_percentage = WIDTH, HEIGHT, 100
    settings = scene.render.image_settings
    settings.file_format, settings.color_mode, settings.color_depth = "OPEN_EXR", "RGB", "32"
    settings.exr_codec = "NONE"  # Packing takes longer than the picture.
    numbers, part = _numbers(), bm.faces.layers.int["part"]
    names = [m.name if m else "" for m in materials]
    groups = {}
    for f in bm.faces:
        name = names[f.material_index]
        if name.startswith("glass"):
            continue
        verts, faces, index, known = groups.setdefault((f[part], name.startswith(SHEER)), ([], [], [], {}))
        face = []
        for v in f.verts:
            if v.index not in known:
                known[v.index] = len(verts)
                verts.append(tuple(v.co))
            face.append(known[v.index])
        faces.append(face)
        index.append(f.index + 1)
    objects = []
    for (p, sheer), (verts, faces, index, _) in groups.items():
        mesh = bpy.data.meshes.new("numbers")
        mesh.from_pydata(verts, [], faces)
        mesh.attributes.new("number", "FLOAT", "FACE").data.foreach_set("value", np.array(index, np.float32))
        mesh.materials.append(numbers)
        obj = bpy.data.objects.new("numbers", mesh)
        obj["part"], obj["sheer"] = p, sheer
        scene.collection.objects.link(obj)
        objects.append(obj)
    return scene, objects


def _swayed(views):
    """The poses, and beside half of them where the visitor's hand may turn it (src/world/hand.ts); furthest where it
    rests. Gives (pose, lift, whether it lies on the route itself)."""
    for n, (pose, lift) in enumerate(views):
        yield pose, lift, True
        rests = pose.get("t", 0.0) in (0.0, 1.0)
        if n % 4 > 1 and not rests:
            continue
        turn, tilt = ((6, 4), (-6, -3), (6, -3), (-6, 4))[(n // 4 * 2 + n % 4) % 4]
        for turn, tilt in ((21, 8), (-21, -6)) if rests else ((turn, tilt),):
            yield dict(pose, azimuth=pose["azimuth"] + turn, elevation=max(0.5, min(88.0, pose["elevation"] + tilt))), lift, False


def _whole(bm, found):
    """Flat surfaces stay in one piece: half a rectangle would stand there as a spike as soon as the view turns."""
    element = bm.faces.layers.int["element"] if "element" in bm.faces.layers.int else None
    left = list(found)
    while left:
        f = bm.faces[left.pop()]
        for e in f.edges:
            for g in list(e.link_faces):  # Turning a face changes the ring round its edges.
                if g.index not in found and g.material_index == f.material_index and abs(g.normal.dot(f.normal)) > 0.9998 and (element is None or g[element] == f[element]):
                    if g.normal.dot(f.normal) < 0:  # Its neighbour was turned to the visitor.
                        g.normal_flip()
                    found.add(g.index)
                    left.append(g.index)
    return found


def faces(bm, materials, views, store=None):
    """Indices of the faces that show from any of `views`, pairs of (pose, lift). Faces only seen from behind are turned.
    `store` keeps the answer, so that a job of its own can find it and the next one use it, or go on where it stopped."""
    start = time.time()
    poses, first = list(_swayed(views)), 0
    front, back = np.zeros(len(bm.faces) + 1, bool), np.zeros(len(bm.faces) + 1, bool)
    way = hashlib.sha256(repr([(sorted(pose.items()), lift, main) for pose, lift, main in poses]).encode()).hexdigest()
    if store and os.path.exists(store):
        with np.load(store) as known:
            if len(known["front"]) != len(front):
                print(f"[seen] {os.path.basename(store)} belongs to another model")
            elif str(known["way"]) == way:
                front, back, first = known["front"], known["back"], int(known["done"])
        print(f"[seen] {os.path.basename(store)}: {first} of {len(poses)} poses done", flush=True)
    if first == len(poses):
        return _collect(bm, front, back, "as kept", start)
    bm.verts.index_update()
    bm.faces.index_update()
    scene, objects = _stage(bm, materials)
    path = os.path.join(tempfile.gettempdir(), "face-numbers.exr")
    for done, (pose, lift, main) in enumerate(poses[first:], first + 1):
        width, height = (WIDTH, HEIGHT) if main else (WIDTH * 2 // 3, HEIGHT * 2 // 3)
        if pose["tall"]:
            width = height * 4 // 5  # UPRIGHT in src/world/route.ts: no upright screen is wider.
        scene.render.resolution_x, scene.render.resolution_y = width, height
        pixels = np.empty(width * height * 4, np.float32)
        camera = lib.orbit_camera("numbers", pose["focus"], pose["azimuth"], pose["elevation"], pose["distance"], pose["fov"] + 7, near=0.1, far=9000)
        bpy.context.collection.objects.unlink(camera)
        scene.collection.objects.link(camera)
        scene.camera, scene.render.filepath = camera, path
        for obj in objects:
            obj.location.z = rise(lift, obj["part"])
        for with_sheer in (False, True) if main and any(o["sheer"] for o in objects) else (False,):
            for obj in objects:
                obj.hide_render = bool(obj["sheer"]) and not with_sheer
            bpy.ops.render.render(write_still=True, scene=scene.name)
            image = bpy.data.images.load(path)
            image.colorspace_settings.name = "Non-Color"
            image.pixels.foreach_get(pixels)
            bpy.data.images.remove(image)
            number, behind = np.rint(pixels[0::4]).astype(np.int64), pixels[1::4] > 0.5
            front[number[~behind]] = True
            back[number[behind]] = True
        if store and (done % 8 == 0 or done == len(poses)):
            np.savez(store + ".part.npz", front=front, back=back, way=way, done=done)
            os.replace(store + ".part.npz", store)
    os.remove(path)
    bpy.data.scenes.remove(scene)
    return _collect(bm, front, back, f"from {len(poses)} poses", start)


def _sheets(bm, seeds):
    """Marks open sheets of which both sides show. Everything else is drawn from its outer side only, so a blind two
    millimetres thick never fights with its own back."""
    layer = bm.faces.layers.int["both"]
    for seed in seeds:
        if bm.faces[seed][layer]:
            continue
        piece, left, still_open = {bm.faces[seed]}, [bm.faces[seed]], False
        while left:
            f = left.pop()
            for e in f.edges:
                still_open = still_open or len(e.link_faces) == 1
                for g in e.link_faces:
                    if g not in piece and g.material_index == f.material_index:
                        piece.add(g)
                        left.append(g)
        for f in piece if still_open else [bm.faces[seed]]:
            f[layer] = 1


def _collect(bm, front, back, source, start):
    bm.faces.ensure_lookup_table()
    bm.faces.index_update()
    for i in np.nonzero(back & ~front)[0]:
        if i:
            bm.faces[i - 1].normal_flip()
    bm.normal_update()
    if "both" in bm.faces.layers.int:
        _sheets(bm, [int(i) - 1 for i in np.nonzero(front & back)[0] if i])
    found = {int(i) - 1 for i in np.nonzero(front | back)[0] if i}
    shown = len(found)
    found = _whole(bm, found)
    print(f"[seen] {shown} of {len(bm.faces)} faces {source}, {len(found)} with the rest of their surfaces ({time.time() - start:.0f}s)", flush=True)
    return found
