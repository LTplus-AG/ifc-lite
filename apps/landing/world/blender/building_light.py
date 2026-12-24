# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""High summer, early afternoon: the light every stop from site to node shares."""
import json
import math
import os

import bpy
from mathutils import Vector

with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "anchors.json"), encoding="utf8") as _f:
    TO_SUN = Vector(json.load(_f)["sun"]["toSun"]).normalized()

SUN_STRENGTH, SUN_COLOUR, SUN_SIZE = 4.2, (1.0, 0.93, 0.83), 0.53  # The same lamp from site to node.
SKY_STRENGTH, SKY_TINT = 0.175, (1.0, 0.965, 0.915)  # A clear day: shadows go deep and stay a little warm.
HAZE = (0.50, 0.60, 0.74)


def sky(strength=SKY_STRENGTH):
    """Physical summer sky without the disc, a little cirrus high up, milky towards the horizon."""
    world = bpy.data.worlds.new("Sky")
    bpy.context.scene.world = world
    world.use_nodes = True
    tree = world.node_tree
    new, link = tree.nodes.new, tree.links.new
    air = new("ShaderNodeTexSky")
    air.sky_type, air.sun_disc, air.altitude = "NISHITA", False, 500
    air.dust_density, air.ozone_density = 0.6, 2.0
    air.sun_elevation = math.asin(TO_SUN.z)
    air.sun_rotation = math.atan2(TO_SUN.x, TO_SUN.y)

    def maths(kind, *values):
        node = new("ShaderNodeMath")
        node.operation = kind
        for socket, value in zip(node.inputs, values):
            if isinstance(value, (int, float)):
                socket.default_value = value
            else:
                link(value, socket)
        return node.outputs[0]

    coord, split = new("ShaderNodeTexCoord"), new("ShaderNodeSeparateXYZ")
    link(coord.outputs["Generated"], split.inputs[0])
    up = maths("MAXIMUM", split.outputs[2], 0.03)
    # Where the view ray meets a sheet of cloud: streaks shorten towards the horizon as real ones do.
    sheet, streaks, wisps = new("ShaderNodeCombineXYZ"), new("ShaderNodeMapping"), new("ShaderNodeTexNoise")
    link(maths("DIVIDE", split.outputs[0], up), sheet.inputs[0])
    link(maths("DIVIDE", split.outputs[1], up), sheet.inputs[1])
    streaks.inputs["Rotation"].default_value[2], streaks.inputs["Scale"].default_value = 0.9, (0.16, 0.55, 1.0)
    link(sheet.outputs[0], streaks.inputs[0])
    link(streaks.outputs[0], wisps.inputs["Vector"])
    wisps.inputs["Scale"].default_value, wisps.inputs["Detail"].default_value, wisps.inputs["Roughness"].default_value = 1.6, 9, 0.58
    wisps.inputs["Distortion"].default_value = 0.5
    thick = new("ShaderNodeMapRange")
    thick.interpolation_type = "SMOOTHSTEP"
    for i, v in ((1, 0.50), (2, 0.80), (3, 0.0), (4, 0.42)):
        thick.inputs[i].default_value = v
    link(wisps.outputs[0], thick.inputs[0])
    low = new("ShaderNodeMapRange")
    for i, v in ((1, 0.03), (2, 0.22), (3, 0.0), (4, 1.0)):
        low.inputs[i].default_value = v
    link(split.outputs[2], low.inputs[0])
    paint = new("ShaderNodeMix")
    paint.data_type = "RGBA"
    link(maths("MULTIPLY", thick.outputs[0], low.outputs[0]), paint.inputs[0])
    warm = new("ShaderNodeMix")
    warm.data_type, warm.blend_type = "RGBA", "MULTIPLY"
    warm.inputs[0].default_value, warm.inputs[7].default_value = 1.0, (*SKY_TINT, 1)
    link(air.outputs[0], warm.inputs[6])
    link(warm.outputs[2], paint.inputs[6])
    white = 0.80 / strength
    paint.inputs[7].default_value = (white * 0.96, white * 0.98, white, 1)
    tree.nodes["Background"].inputs["Strength"].default_value = strength
    link(paint.outputs[2], tree.nodes["Background"].inputs["Color"])
    return world


def sun(strength=SUN_STRENGTH):
    data = bpy.data.lights.new("Sun", "SUN")
    data.energy, data.angle, data.color = strength, math.radians(SUN_SIZE), SUN_COLOUR
    lamp = bpy.data.objects.new("Sun", data)
    lamp.rotation_euler = (-TO_SUN).to_track_quat("-Z", "Y").to_euler()
    bpy.context.scene.collection.objects.link(lamp)
    return lamp


def exposure(stops):
    bpy.context.scene.view_settings.exposure = stops
