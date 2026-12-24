# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""Proves the pipeline: a small concrete frame, sun and sky, one lightmap, one plate, one GLB."""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bpy  # noqa: E402
import lib  # noqa: E402

out = lib.args()[0]
scene = lib.reset()
bpy.ops.mesh.primitive_plane_add(size=30)
for level in range(3):
    bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 0, level * 3.2 + 3.1))
    bpy.context.object.scale = (12, 7, 0.3)
    for x in (-5, 0, 5):
        for y in (-3, 3):
            bpy.ops.mesh.primitive_cube_add(size=1, location=(x, y, level * 3.2 + 1.45))
            bpy.context.object.scale = (0.4, 0.4, 2.95)
bpy.ops.object.select_all(action="SELECT")
bpy.context.view_layer.objects.active = bpy.context.selected_objects[0]
bpy.ops.object.join()
frame = bpy.context.object
bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
material = bpy.data.materials.new("Concrete")
material.use_nodes = True
material.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (0.55, 0.54, 0.51, 1)
frame.data.materials.clear()
frame.data.materials.append(material)
world = bpy.data.worlds.new("World")
scene.world = world
world.use_nodes = True
sky = world.node_tree.nodes.new("ShaderNodeTexSky")
sky.sun_elevation, sky.sun_rotation = 0.5, 2.4
world.node_tree.links.new(sky.outputs[0], world.node_tree.nodes["Background"].inputs[0])
world.node_tree.nodes["Background"].inputs[1].default_value = 0.12
lib.lightmap_uv(frame)
lib.bake_lightmap(frame, os.path.join(out, "selftest-lm.exr"), size=1024, samples=128)
lib.export_glb(os.path.join(out, "selftest.glb"), [frame])
lib.plate(os.path.join(out, "selftest.png"), lib.orbit_camera("Rest", (0, 0, 4), 35, 14, 32), 1280, 720, 128)
