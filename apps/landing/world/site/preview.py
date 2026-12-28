# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""preview.py FOLDER OUT_PREFIX az,el,dist,fov[,suncompass,sunel] ...: quick stills to choose a view."""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import stage  # noqa: E402
from stage import lib  # noqa: E402

folder, prefix, *views = lib.args()
scene = lib.reset()
S = 100.0
stage.heightfield(folder, "wide", S, 1024, hole=74000)
stage.heightfield(folder, "alps", S, 2048, hole=23500)
stage.heightfield(folder, "mid", S, 2048)
lamp = sky = None
for i, view in enumerate(views):
    az, el, dist, fov, sc, se = [float(v) for v in view.split(",")]
    if lamp:
        import bpy
        bpy.data.objects.remove(lamp)
    lamp = stage.sun(sc, se, 3.0, (1, 0.62, 0.36))
    stage.sky(sc, se, 0.35)
    scene.view_settings.exposure = 0.3
    lib.plate(f"{prefix}{i}.png", lib.orbit_camera("Rest", (0, 0, 0), az, el, dist * 1000 / S, fov, 5, 30000), 960, 540, 48)
