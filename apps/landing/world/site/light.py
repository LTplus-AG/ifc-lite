# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""light.py FOLDER RING [RING...]: path-traces the sunrise over the relief, seen from straight above.

For every ring: `<ring>-sun-NN.png`, one per sun elevation (white where the sun reaches, 16 bit grey), and
`<ring>-sky.png`, skylight with one bounce. `pack.py` folds them into the page's light map.
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bpy  # noqa: E402
import stage  # noqa: E402
from stage import lib  # noqa: E402

SIZE = {"wide": 1024, "alps": 3072, "mid": 2048, "near": 1536, "home": 1536}
ORDER = ["wide", "alps", "mid", "near", "home"]
ELEVATIONS = [-2.0 + 0.5 * i for i in range(21)] + [9.0 + i for i in range(13)]
S = 100.0


def compass(elevation):
    """The sun's bearing in the building's axes; the same line as HOURS in src/world/levels/site/daylight.ts."""
    points = [(-9, 96), (-5, 99), (2.4, 104), (7.5, 106), (16, 110), (30, 205)]
    for (e0, c0), (e1, c1) in zip(points, points[1:]):
        if elevation <= e1:
            return c0 + (c1 - c0) * (elevation - e0) / (e1 - e0)
    return points[-1][1]


def main():
    folder, *rings = lib.args()
    clay = stage.plain_material("clay", (0.35, 0.35, 0.35), 1.0)
    clay.node_tree.nodes["Principled BSDF"].inputs["Specular IOR Level"].default_value = 0
    for ring in rings:
        scene = lib.reset(8)
        clay = stage.plain_material("clay", (0.35, 0.35, 0.35), 1.0)
        clay.node_tree.nodes["Principled BSDF"].inputs["Specular IOR Level"].default_value = 0
        at = ORDER.index(ring)
        for i in range(max(0, at - 2), min(len(ORDER), at + 1)):
            name = ORDER[i]
            hole = stage.HALF[ORDER[i + 1]] * 0.98 if i < at else 0
            stage.heightfield(folder, name, S, SIZE[name] if i == at else 1024, clay, hole=hole)
        half = stage.HALF[ring] / S
        data = bpy.data.cameras.new("Top")
        data.type, data.ortho_scale = "ORTHO", 2 * half
        data.clip_start, data.clip_end = 1, 2000
        camera = bpy.data.objects.new("Top", data)
        camera.location = (0, 0, 600)
        bpy.context.collection.objects.link(camera)
        scene.camera = camera
        render = scene.render
        render.resolution_x = render.resolution_y = SIZE[ring]
        render.use_persistent_data = True
        render.image_settings.file_format = "PNG"
        render.image_settings.color_mode = "BW"
        render.image_settings.color_depth = "16"
        scene.view_settings.view_transform = "Raw"
        scene.view_settings.look = "None"
        scene.cycles.max_bounces = 0
        scene.cycles.use_denoising = False
        world = bpy.data.worlds.new("Night")
        scene.world = world
        world.use_nodes = True
        shade = world.node_tree.nodes["Background"]
        shade.inputs["Strength"].default_value = 0
        for i, elevation in enumerate(ELEVATIONS):
            lamp = stage.sun(compass(elevation), elevation, 400.0)
            render.filepath = os.path.join(folder, f"{ring}-sun-{i:02d}.png")
            bpy.ops.render.render(write_still=True)
            bpy.data.objects.remove(lamp)
        shade.inputs["Color"].default_value = (1, 1, 1, 1)
        shade.inputs["Strength"].default_value = 1.0 / 0.35 * 0.8
        scene.cycles.samples = 96
        scene.cycles.max_bounces = 2
        scene.cycles.use_denoising = True
        render.filepath = os.path.join(folder, f"{ring}-sky.png")
        bpy.ops.render.render(write_still=True)
        print(f"[light] {ring}", flush=True)


main()
