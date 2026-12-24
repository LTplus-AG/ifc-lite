# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""Shared Blender helpers for the landing world: device setup, lightmap baking, plates, export.

Every level script imports this. See ../README.md for the contract the outputs must meet.
Blender is Z-up in metres, like IFC; the glTF exporter converts to the Y-up the page uses.
"""
import math
import os
import sys
import time

import bpy


def args():
    """Arguments after `--` on the Blender command line."""
    return sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []


def reset(samples=256):
    """An empty scene, Cycles on the GPU, AgX view, metres."""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    prefs = bpy.context.preferences.addons["cycles"].preferences
    for kind in ("OPTIX", "CUDA", "NONE"):
        try:
            prefs.compute_device_type = kind
            prefs.get_devices()
        except TypeError:
            continue
        gpus = [d for d in prefs.devices if d.type == kind]
        if gpus:
            for d in prefs.devices:
                d.use = d.type == kind
            break
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "GPU" if gpus else "CPU"
    scene.cycles.samples = samples
    scene.cycles.use_denoising = True
    scene.cycles.denoiser = "OPENIMAGEDENOISE"
    scene.cycles.max_bounces = 10
    scene.view_settings.view_transform = "AgX"
    scene.view_settings.look = "AgX - Medium High Contrast"
    print(f"[lib] {kind} {[d.name for d in gpus]}")
    return scene


def lightmap_uv(obj, margin=0.004, angle=66):
    """Adds the second UV set the page reads as the lightmap channel (glTF TEXCOORD_1)."""
    mesh = obj.data
    while len(mesh.uv_layers) < 1:
        mesh.uv_layers.new(name="UVMap")
    layer = mesh.uv_layers.get("Lightmap") or mesh.uv_layers.new(name="Lightmap")
    mesh.uv_layers.active = layer
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(angle_limit=math.radians(angle), island_margin=margin)
    bpy.ops.object.mode_set(mode="OBJECT")


def bake_lightmap(obj, path, size=2048, samples=512, direct=True):
    """Bakes incoming diffuse light (no albedo) to a linear float EXR, denoised, on UV set 'Lightmap'."""
    start = time.time()
    scene = bpy.context.scene
    image = bpy.data.images.new(os.path.basename(path), size, size, alpha=False, float_buffer=True)
    image.colorspace_settings.name = "Linear Rec.709"
    nodes = []
    for slot in obj.material_slots:
        tree = slot.material.node_tree
        node = tree.nodes.new("ShaderNodeTexImage")
        node.image = image
        tree.nodes.active = node
        nodes.append((tree, node))
    obj.data.uv_layers.active = obj.data.uv_layers["Lightmap"]
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    keep = scene.cycles.samples
    scene.cycles.samples = samples
    bpy.ops.object.bake(type="DIFFUSE", pass_filter={"INDIRECT"} | ({"DIRECT"} if direct else set()), margin=8, use_clear=True)
    scene.cycles.samples = keep
    for tree, node in nodes:
        tree.nodes.remove(node)
    image.filepath_raw = path
    image.file_format = "OPEN_EXR"
    image.save()
    print(f"[lib] baked {obj.name} {size}px in {time.time() - start:.1f}s -> {path}")
    return image


def plate(path, camera, width=2560, height=1440, samples=512):
    """Path-traced still from `camera`: the poster, the no-WebGL fallback and the rest-pose refinement."""
    start = time.time()
    scene = bpy.context.scene
    scene.camera = camera
    scene.render.resolution_x, scene.render.resolution_y = width, height
    scene.render.resolution_percentage = 100
    scene.cycles.samples = samples
    scene.render.image_settings.file_format = "PNG"
    scene.render.filepath = path
    bpy.ops.render.render(write_still=True)
    print(f"[lib] plate {width}x{height}@{samples} in {time.time() - start:.1f}s -> {path}")


def orbit_camera(name, focus, azimuth, elevation, distance, fov=35.0, near=None, far=None):
    """The page's camera model (src/world/journey.ts) in Blender: vertical fov, degrees, Z-up.

    azimuth 0 looks along +Y from the south; positive turns the camera east (counter-clockwise from above).
    """
    az, el = math.radians(azimuth), math.radians(elevation)
    from mathutils import Vector
    offset = Vector((math.sin(az) * math.cos(el), -math.cos(az) * math.cos(el), math.sin(el))) * distance
    data = bpy.data.cameras.new(name)
    data.sensor_fit = "VERTICAL"
    data.angle_y = math.radians(fov)
    data.clip_start = near or distance * 0.005
    data.clip_end = far or distance * 1000
    cam = bpy.data.objects.new(name, data)
    cam.location = Vector(focus) + offset
    cam.rotation_euler = (-offset).to_track_quat("-Z", "Y").to_euler()
    bpy.context.collection.objects.link(cam)
    return cam


def world_hdri(path, strength=1.0, rotation=0.0):
    """Lights the scene with an equirectangular HDRI, turned about Z by `rotation` degrees."""
    world = bpy.data.worlds.new("World")
    bpy.context.scene.world = world
    world.use_nodes = True
    tree = world.node_tree
    env = tree.nodes.new("ShaderNodeTexEnvironment")
    env.image = bpy.data.images.load(path)
    mapping = tree.nodes.new("ShaderNodeMapping")
    mapping.inputs["Rotation"].default_value[2] = math.radians(rotation)
    coord = tree.nodes.new("ShaderNodeTexCoord")
    tree.links.new(coord.outputs["Generated"], mapping.inputs["Vector"])
    tree.links.new(mapping.outputs["Vector"], env.inputs["Vector"])
    tree.links.new(env.outputs["Color"], tree.nodes["Background"].inputs["Color"])
    tree.nodes["Background"].inputs["Strength"].default_value = strength


def export_glb(path, objects=None):
    """Writes a GLB with both UV sets and custom properties (the IFC ids live in `extras`)."""
    if objects is not None:
        bpy.ops.object.select_all(action="DESELECT")
        for obj in objects:
            obj.select_set(True)
    bpy.ops.export_scene.gltf(
        filepath=path, export_format="GLB", use_selection=objects is not None,
        export_extras=True, export_yup=True, export_apply=True, export_tangents=False, export_animations=False,
    )
    print(f"[lib] exported {path} {os.path.getsize(path) / 1e6:.2f} MB")
