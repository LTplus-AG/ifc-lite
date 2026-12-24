# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""The eight bolts of the connection, made with the shapes and materials of the bolt stop, so zooming in finds the same ones."""
import math
import random

import bpy

import bolt_materials
import bolt_scene
import node_steel
from space_kit import Part


def _join(name, objects):
    bpy.ops.object.select_all(action="DESELECT")
    for obj in objects:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = objects[0]
    bpy.ops.object.join()
    objects[0].name = name
    bpy.ops.object.shade_smooth_by_angle(angle=math.radians(28))
    return objects[0]


def bolts(maps, nuts, sides, hero_sides):
    """The hero bolt's head and washer, and everything else. `maps` holds what bolt_textures.py drew, `sides` is how round they are."""
    metal, face = bolt_materials.zinc("Zinc", maps), bolt_materials.zinc("Zinc top", maps, marks="round")
    flat = bolt_materials.zinc("Zinc washer", maps, edge=0.02, bare_gain=0.6)

    def head(name, sides, at=(0.0, 0.0), turn=0.0):
        made = [bolt_scene.smooth_head(name, metal, at, turn, sides, cap=face), bolt_scene.washer(f"{name} washer", flat, at, sides)]
        return [bolt_scene.in_building(obj) for obj in made]

    others = [obj for at, turn in bolt_scene.NEIGHBOURS for obj in head("Bolt", sides, at, turn)]
    rng, tails = random.Random(20), Part("Tails", nuts, "steel")
    for y in node_steel.BOLT_Y:
        for z in node_steel.BOLT_Z:
            node_steel.tail(tails, y, z, rng.uniform(0, 1))
    return [_join("HeroBolt", head("Hero", hero_sides)), _join("Bolts", [*others, tails.done(28)])]
