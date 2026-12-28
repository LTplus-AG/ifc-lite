# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""Stop 3, the storey: the same scene as stop 2, cut open 2.2 m above the floor of OG2, cut faces painted solid.

    tools/blender.sh world/blender/storey.py OUT_DIR TASK...

Each line can be a job of its own; the file it starts from is in brackets, all in OUT_DIR.
    seen                                       find the faces the way through ever shows [stage.blend]
    open                                       cut the house, keep it as open.blend, take it apart as cut.blend [stage.blend]
    look:NAME,WIDTH,SAMPLES,AZ,EL,DIST,X,Y,Z   a test picture [open.blend]
    plate:WIDTH,SAMPLES                        the still at the rest pose, scene-linear [open.blend]
    plate-p:WIDTH,SAMPLES                      the same for upright screens, four wide and five high [open.blend]
    sunlight:SAMPLES                           the still again, small, and the sun's part of it, for src/world/life [open.blend]
    ground:WIDTH,SAMPLES                       the garden from above with the short shadow of the open house [open.blend]
    shell:SIZE,SAMPLES  trim:SAMPLES           atlas; house.glb with the light on slender parts [cut.blend]
"""
import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bpy  # noqa: E402,I001  (first: it brings bmesh along where Blender is a Python module)
import bmesh  # noqa: E402

import bakes  # noqa: E402
import building_live as live  # noqa: E402
import building_room  # noqa: E402
import building_scene  # noqa: E402
import lib  # noqa: E402
import parts  # noqa: E402
import route  # noqa: E402
import seen as seen_by  # noqa: E402

# Things that hang in the way of a view from above and are not part of what a section shows. Those of the corner room stay:
# at stop 4 they hang there.
LOOSE = ("IfcShadingDevice",)


def views():
    """Everywhere the camera is while this level shows."""
    return [(p, 0.0) for p in [*route.way(2.64, 2.97, 9), *route.way(3, 3.93, 14), route.upright("storey")]]


def open_house(out, looking=False):
    """Replaces the scene's house by everything below the plane, whole, and its caps; `looking` only finds out what shows."""
    with open(os.path.join(building_scene.MODEL, "terrace.json"), encoding="utf8") as f:
        facts = json.load(f)
    elements = {row["globalId"]: i + 1 for i, row in enumerate(facts["elements"])}
    objects = live.house_objects()
    kept = [o for o in objects if not (o.get("ifc_type") in LOOSE and o.get("storey") == "OG2" and not building_room.at_window(o))]
    whole, mats = parts.gather(kept, elements)
    parts.close(whole, mats, kept, elements)
    p_layer = whole.faces.layers.int["part"]
    bmesh.ops.delete(whole, geom=[f for f in whole.faces if f[p_layer] > 0], context="FACES")
    whole.normal_update()
    for obj in objects:
        bpy.data.objects.remove(obj)
    model = parts.pull(whole, mats, lambda f: True, "section model")
    if not looking:
        keep(out, "open")
    whole.faces.index_update()
    seen = seen_by.faces(whole, mats, views(), live.fresh(out, os.path.join("storey", "seen.npz"), looking))
    if looking:
        return
    seen = parts.settle(whole, mats, seen)
    rows = parts.renumber(whole, seen, facts)
    with open(os.path.join(out, "storey", "facts.json"), "w", encoding="utf8") as f:
        json.dump(rows, f, ensure_ascii=False, separators=(",", ":"))
    finish = [parts.finish_of(m) for m in mats]
    bpy.data.objects.remove(model)
    panes = parts.panes(whole, mats)
    shell = parts.pull(whole, mats, lambda f: f.index in seen and finish[f.material_index] == "shell", "shell")
    trim = parts.pull(whole, mats, lambda f: f.index in seen and finish[f.material_index] == "trim", "trim")
    parts.pull(whole, mats, lambda f: f.index not in seen or finish[f.material_index] == "panes", "rest")
    panes.hide_render = True
    live.above_ground(shell)
    parts.shorten(trim)
    # The open storey fills the frame; the floors below it are seen past its edge.
    bakes.atlas_uv(shell, lambda c, n: 1.0 if c.z > 6.75 else 0.5)
    keep(out, "cut")


def keep(out, name):
    bpy.ops.wm.save_as_mainfile(filepath=os.path.join(out, "storey", f"{name}.blend"), copy=True, compress=True)


def trim(out, samples):
    objects = [bpy.data.objects[n] for n in ("shell", "trim", "panes")]
    bakes.to_vertices(objects[1], samples, live.rest_camera("storey"))
    for obj in objects:
        obj.data.attributes.remove(obj.data.attributes["_PART"])
        bakes.plain(obj)
    bakes.export(os.path.join(out, "storey", "house.glb"), objects)


def look(out, spec):
    name, width, samples, az, el, dist, x, y, z = spec.split(",")
    camera = lib.orbit_camera(name, (float(x), float(y), float(z)), float(az), float(el), float(dist), near=0.5, far=3000)
    lib.plate(os.path.join(out, f"{name}.png"), camera, int(width), int(width) * 9 // 16, int(samples))


def main():
    sys.stdout.reconfigure(line_buffering=True)  # So that a job that hangs shows where.
    out, *tasks = lib.args()
    os.makedirs(os.path.join(out, "storey"), exist_ok=True)
    lib.reset(64)
    loaded = None
    for task in tasks:
        verb, _, spec = task.partition(":")
        numbers = [int(v) for v in spec.split(",")] if spec and verb != "look" else []
        source = "stage" if verb in ("open", "seen") else "storey/cut" if verb in ("shell", "trim") else "storey/open"
        start = time.time()
        if source != loaded or verb in ("open", "seen"):
            live.reopen(out, source)
            loaded = source
        {
            "open": lambda: open_house(out), "seen": lambda: open_house(out, looking=True), "look": lambda: look(out, spec),
            "plate": lambda: live.exr(os.path.join(out, "storey", "plate.exr"), live.rest_camera("storey"), numbers[0], numbers[0] * 9 // 16, numbers[1]),
            "plate-p": lambda: live.upright(os.path.join(out, "storey", "plate-p.exr"), "storey", *numbers),
            "shell": lambda: bakes.to_atlas(bpy.data.objects["shell"], os.path.join(out, "storey", "shell.exr"), *numbers, live.rest_camera("storey")),
            "sunlight": lambda: live.sunlight(out, "storey", *numbers), "trim": lambda: trim(out, *numbers), "ground": lambda: live.ground(os.path.join(out, "storey"), *numbers, far=False),
        }[verb]()
        print(f"[storey] {task} {time.time() - start:.1f}s")


main()
