# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""skylight.py CITY_WORK OUT.png [samples]: how much sky every spot of the quarter's ground sees, from straight above.

Houses and trees shade the ground but do not hide it from the camera. 819.2 m square, white is open sky.
"""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "site"))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bpy  # noqa: E402
import leaves  # noqa: E402
import numpy as np  # noqa: E402
import outlook_mesh as shapes  # noqa: E402
import stage  # noqa: E402
from stage import lib  # noqa: E402

city, out, *rest = lib.args()
scene = lib.reset(int(rest[0]) if rest else 96)
data = np.load(os.path.join(city, "outlook.npz"))
white = stage.plain_material("white", (0.8, 0.8, 0.8), 1.0)
white.node_tree.nodes["Principled BSDF"].inputs["Specular IOR Level"].default_value = 0
shapes.grid_mesh("ground", -409.6, 409.6, 819.2 / 820, data["round"], white)
shapes.triangles("walls", data["walls"], material=white).visible_camera = False
shapes.triangles("roofs", data["roofs"], material=white).visible_camera = False
leaves.plant(data["trees"])
for obj in bpy.data.collections["trees"].objects:
    obj.visible_camera = False
world = bpy.data.worlds.new("Open sky")
scene.world = world
world.use_nodes = True
world.node_tree.nodes["Background"].inputs["Color"].default_value = (1, 1, 1, 1)
world.node_tree.nodes["Background"].inputs["Strength"].default_value = 1
# Light passes half blocked by leaves, and walls give some back: two bounces.
scene.cycles.max_bounces = 2
camera = bpy.data.cameras.new("Top")
camera.type, camera.ortho_scale = "ORTHO", 819.2
camera.clip_start, camera.clip_end = 1, 2000
top = bpy.data.objects.new("Top", camera)
top.location = (0, 0, 900)
bpy.context.collection.objects.link(top)
scene.camera = top
render = scene.render
render.resolution_x = render.resolution_y = 2048
render.image_settings.file_format, render.image_settings.color_mode, render.image_settings.color_depth = "PNG", "BW", "16"
scene.view_settings.view_transform, scene.view_settings.look = "Raw", "None"
render.filepath = out
bpy.ops.render.render(write_still=True)
print("skylight", out)
