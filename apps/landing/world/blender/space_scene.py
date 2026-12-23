# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""Puts the corner room together. `space.py` and `node.py` both start here, so the two stops share one light."""
import os

import bolt_materials
import lib
import node_bolts
import node_marks
import node_materials
import node_steel
import node_welds
import space_kit
import space_light
import space_shell

FOCUS = (8.2, -3.4, 8.0)
EXPOSURE = 1.45
REST = {"azimuth": -122, "elevation": -0.5, "distance": 4.8, "fov": 42}


def camera(name="Rest", **change):
    pose = {**REST, **change}
    return lib.orbit_camera(name, FOCUS, pose["azimuth"], pose["elevation"], pose["distance"], pose["fov"], near=0.02, far=5000)


def build(work, samples=128, props=True, detail=False):
    """`detail` is the connection stop: rounder bolts and finer welds, but the same ones in the same light as in the room."""
    scene = lib.reset(samples)
    space_kit.TEX["dir"] = os.path.join(work, "tex")
    objects = space_shell.load()
    # The maps of the bolt stop, from bolt_textures.py.
    maps = os.path.abspath(os.path.join(work, "..", "bolt"))
    bolt_materials.in_building()
    paint, zinc = node_materials.painted_steel(maps=maps), node_materials.zinc_flake()
    steel = node_steel.frame(paint)
    steel += node_bolts.bolts(maps, zinc, *((96, 192) if detail else (24, 24)))
    steel.append(node_welds.welds(paint) if detail else node_welds.welds(paint, 0.01, 4))
    # From across the room a third of a millimetre is too little to tell paint from the steel under it.
    steel += node_marks.marks(node_materials.marker("MarkerWhite", node_marks.WHITE), 0.0003 if detail else 0.001)
    for obj in steel:
        obj["group"] = "steel"
    objects += steel
    if props and os.path.exists(os.path.join(os.path.dirname(__file__), "space_props.py")):
        import space_props
        objects += space_props.build(work)
    space_light.sun()
    space_light.glint()
    space_light.bounce()
    print("[space] sky:", space_light.sky(work))
    scene.view_settings.exposure = EXPOSURE
    scene.cycles.max_bounces = 12
    scene.cycles.diffuse_bounces = 8
    scene.cycles.transparent_max_bounces = 24
    scene.cycles.sample_clamp_indirect = 6
    scene.cycles.blur_glossy = 0.5
    return scene, objects
