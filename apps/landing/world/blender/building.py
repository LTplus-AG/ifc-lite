# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""Stop 2, the building. Tasks run in order in one Blender, sharing the scene; without `stage` they start from
its file, so every line of the list below can be a job of its own:

    tools/blender.sh world/blender/building.py OUT_DIR TASK...

    stage                                   build the scene from the model and save OUT_DIR/stage.blend
    reopen                                  go back to stage.blend (the bakes take the scene apart)
    seen                                    find the faces the way through ever shows (scene is used up)
    split                                   take the house apart: facts.json and house.blend
    shell:SIZE,SAMPLES  trim:SAMPLES        its atlas; house.glb with the light on slender parts (both start from house.blend)
    ground:WIDTH,SAMPLES  garden:SAMPLES    pictures from above; trees, plants, neighbours
    reflection:SAMPLES                      the house, trees and sky in the lake (takes the scene apart)
    mirror:SAMPLES  sky                     what the glass reflects; hills and sky
    plate:WIDTH,SAMPLES                     the still at the rest pose
    plate-p:WIDTH,SAMPLES                   the same for upright screens, four wide and five high
    sunlight:SAMPLES                        the still again, small, and the sun's part of it, for src/world/life
    look:NAME,WIDTH,SAMPLES,AZ,EL,DIST,X,Y,Z  a test picture from the page's orbit camera (IFC axes)
"""
import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bpy  # noqa: E402

import building_context  # noqa: E402
import building_light as light  # noqa: E402
import building_garden  # noqa: E402
import building_live as live  # noqa: E402
import building_scene  # noqa: E402
import building_site  # noqa: E402
import lib  # noqa: E402
import route  # noqa: E402

EXPOSURE = 0.9


def timed(label, work):
    start = time.time()
    result = work()
    print(f"[building] {label} {time.time() - start:.1f}s")
    return result


def stage(out):
    lib.reset(64)
    _, facts = timed("house", lambda: building_scene.build(os.path.join(out, "..", "..", "space")))
    timed("garden", lambda: building_site.build(facts))
    timed("surroundings", lambda: building_context.build(os.path.join(out, "..", "..")))
    light.sky()
    light.sun()
    light.exposure(EXPOSURE)
    bpy.ops.wm.save_as_mainfile(filepath=os.path.join(out, "stage.blend"))


def open_stage(out, name="stage"):
    lib.reset(64)
    live.reopen(out, name)


def look(out, spec):
    name, width, samples, az, el, dist, x, y, z = spec.split(",")
    camera = lib.orbit_camera(name, (float(x), float(y), float(z)), float(az), float(el), float(dist), route.stops()["building"]["fov"], near=0.5, far=6000)
    lib.plate(os.path.join(out, f"{name}.png"), camera, int(width), int(width) * 9 // 16, int(samples))


def plate(out, width, samples):
    """The still at the exact rest pose, scene-linear; encode.py gives it the page's tone curve."""
    live.exr(os.path.join(out, "plate.exr"), live.rest_camera("building"), width, width * 9 // 16, samples)


def facts():
    with open(os.path.join(building_scene.MODEL, "terrace.json"), encoding="utf8") as f:
        return json.load(f)


def main():
    sys.stdout.reconfigure(line_buffering=True)  # So that a job that hangs shows where.
    out, *tasks = lib.args()
    if tasks[0].split(":")[0] in ("shell", "trim"):
        open_stage(out, "house")
    elif tasks[0] != "stage":
        open_stage(out)
    for task in tasks:
        verb, _, spec = task.partition(":")
        work = {
            "stage": lambda: stage(out), "look": lambda: look(out, spec), "reopen": lambda: open_stage(out),
            "plate": lambda: plate(out, *map(int, spec.split(","))),
            "plate-p": lambda: live.upright(os.path.join(out, "plate-p.exr"), "building", *map(int, spec.split(","))),
            "seen": lambda: live.split_house(out, facts(), looking=True), "split": lambda: live.split(out, facts()),
            "shell": lambda: live.shell(out, *map(int, spec.split(","))), "trim": lambda: live.trim(out, int(spec)),
            "ground": lambda: live.ground(out, *map(int, spec.split(","))),
            "sunlight": lambda: live.sunlight(out, "building", int(spec)),
            # The passes of `sunlight` would still be on.
            "reflection": lambda: (open_stage(out), live.reflection(out, int(spec))), "mirror": lambda: live.mirror(out, int(spec)),
            "sky": lambda: live.sky(out), "garden": lambda: building_garden.garden(out, int(spec)),
        }[verb]
        timed(task, work)


main()
