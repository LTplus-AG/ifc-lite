# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""Renders named passes of a stop's rest pose to float files, for the life scripts beside this one."""
import os
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
WORLD = os.path.abspath(os.path.join(HERE, "..", "..", "..", "..", "world"))
sys.path.insert(0, os.path.join(WORLD, "blender"))
import bpy  # noqa: E402


def render(stem, passes, width, height, samples, denoise=()):
    """`passes` maps an ending to a render layer socket. Writes STEM-<ending>-0001.exr, the ones in `denoise` cleaned."""
    start = time.time()
    scene, layer = bpy.context.scene, bpy.context.view_layer
    scene.render.resolution_x, scene.render.resolution_y = width, height
    scene.render.resolution_percentage = 100
    scene.cycles.samples = samples
    scene.cycles.use_denoising = False
    layer.cycles.denoising_store_passes = True
    scene.use_nodes = True
    scene.render.use_compositing = True
    tree = scene.node_tree
    tree.nodes.clear()
    source = tree.nodes.new("CompositorNodeRLayers")
    for ending, socket in passes.items():
        out = source.outputs[socket]
        if ending in denoise:
            clean = tree.nodes.new("CompositorNodeDenoise")
            tree.links.new(out, clean.inputs["Image"])
            tree.links.new(source.outputs["Denoising Normal"], clean.inputs["Normal"])
            tree.links.new(source.outputs["Denoising Albedo"], clean.inputs["Albedo"])
            out = clean.outputs[0]
        file = tree.nodes.new("CompositorNodeOutputFile")
        file.base_path = os.path.dirname(stem)
        file.format.file_format, file.format.color_depth, file.format.color_mode = "OPEN_EXR", "32", "RGB"
        file.file_slots[0].path = f"{os.path.basename(stem)}-{ending}-"
        tree.links.new(out, file.inputs[0])
    bpy.ops.render.render()
    print(f"[life] {stem} {width}x{height}@{samples} in {time.time() - start:.0f}s")


def group(name, objects):
    """Gives lamps a light group of their own."""
    bpy.context.view_layer.lightgroups.add(name=name)
    for obj in objects:
        obj.lightgroup = name
