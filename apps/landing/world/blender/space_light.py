# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""Early afternoon light for the room and the connection: sun from anchors.json, sky and view from a panorama."""
import json
import math
import os

import bpy
from mathutils import Vector

import lib

HERE = os.path.dirname(os.path.abspath(__file__))
with open(os.path.join(HERE, "..", "anchors.json"), encoding="utf8") as _f:
    ANCHORS = json.load(_f)

VIEW = (72.0, 172.0, -25.0, 30.0)


def sun(energy=4.2):
    """The same lamp as in the panorama, whose sky holds the glow but not the disc."""
    data = bpy.data.lights.new("Sun", "SUN")
    data.energy, data.color, data.angle = energy, (1.0, 0.93, 0.83), math.radians(0.53)
    obj = bpy.data.objects.new("Sun", data)
    obj.rotation_euler = Vector([-v for v in ANCHORS["sun"]["toSun"]]).to_track_quat("-Z", "Y").to_euler()
    bpy.context.collection.objects.link(obj)
    return obj


def glint(close=False, center=(9.62, -3.30, 9.36), radius=0.75):
    """The sun again, thrown up by the lake: the only sunlight that can reach the connection, which sits high in the
    shadow of the slab. A soft-edged patch with the net of bright lines that small waves draw. `close` is the light of
    the connection's own picture: the height, colour and strength bolt.py uses, and calmer water, so stop 6 takes over
    a surface lit the same way."""
    energy, rise, bright, dim = (78.0, 0.12, 1.30, 0.80) if close else (75.0, 0.30, 1.75, 0.42)
    data = bpy.data.lights.new("Glint", "SPOT")
    direction = Vector((0.366, 0.785, rise)).normalized()
    distance = 14.0
    data.spot_size = 2 * math.atan(radius / distance)
    data.spot_blend = 0.55
    data.shadow_soft_size = 0.02
    data.color = (1.0, 0.86, 0.68) if close else (1.0, 0.90, 0.77)
    data.energy = energy * distance * distance
    data.use_nodes = True
    tree = data.node_tree
    new, link = tree.nodes.new, tree.links.new
    coord, sway, shift, bend = new("ShaderNodeTexCoord"), new("ShaderNodeTexNoise"), new("ShaderNodeVectorMath"), new("ShaderNodeVectorMath")
    sway.inputs["Scale"].default_value, sway.inputs["Detail"].default_value = 85.0, 1.0
    shift.operation, bend.operation = "SCALE", "ADD"
    shift.inputs["Scale"].default_value = 0.011
    link(coord.outputs["Normal"], sway.inputs["Vector"])
    link(sway.outputs["Color"], shift.inputs[0])
    link(coord.outputs["Normal"], bend.inputs[0])
    link(shift.outputs[0], bend.inputs[1])
    # Cells of about 11 cm on the steel, 14 m away.
    net = new("ShaderNodeTexVoronoi")
    net.feature = "DISTANCE_TO_EDGE"
    net.inputs["Scale"].default_value = 125.0
    link(bend.outputs[0], net.inputs["Vector"])
    ramp = new("ShaderNodeMapRange")
    ramp.interpolation_type = "SMOOTHERSTEP"
    for key, v in (("From Min", 0.0), ("From Max", 0.24), ("To Min", bright), ("To Max", dim)):
        ramp.inputs[key].default_value = v
    link(net.outputs["Distance"], ramp.inputs["Value"])
    link(ramp.outputs["Result"], tree.nodes["Emission"].inputs["Strength"])
    obj = bpy.data.objects.new("Glint", data)
    obj.location = Vector(center) - direction * distance
    obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    bpy.context.collection.objects.link(obj)
    return obj


def bounce(energy=4.5):
    """What an interior photographer adds: one large soft light thrown at the ceiling, here half a stop on concrete and beam."""
    data = bpy.data.lights.new("Bounce", "AREA")
    data.shape, data.size, data.size_y = "RECTANGLE", 5.0, 3.0
    data.energy, data.color = energy, (1.0, 0.955, 0.89)
    obj = bpy.data.objects.new("Bounce", data)
    obj.location = (6.4, -1.75, 7.0)
    obj.rotation_euler = (math.pi, 0, 0)
    obj.visible_camera = obj.visible_glossy = obj.visible_transmission = False
    bpy.context.collection.objects.link(obj)
    return obj


def refresh(work, close=False):
    """Puts today's lights into a stored scene, so light can change without unwrapping anything again."""
    for obj in [o for o in bpy.data.objects if o.type == "LIGHT"]:
        bpy.data.objects.remove(obj)
    sun()
    glint(close)
    bounce()
    print("[light] sky:", sky(work))


def sky(work):
    """The city stop's panorama if it is there, a CC0 lake and mountain HDRI if not."""
    city = os.path.join(work, "..", "city")
    pano, view = os.path.join(city, "context-pano.exr"), os.path.join(city, "context-view.exr")
    if not os.path.exists(pano):
        lib.world_hdri(os.path.join(work, "hdri", "pizzo_pernice_4k.hdr"), 1.1, 65.0)
        return "stand-in"
    # Its middle column looks north, Blender expects east.
    lib.world_hdri(os.path.abspath(pano), 1.0, -90.0)
    if not os.path.exists(view):
        return "context"
    _sharp(os.path.abspath(view))
    return "context with the sharp crop"


def _sharp(path):
    """Lays the finer picture of the lake over its part of the sky. VIEW: compass degrees, then height above the horizon."""
    tree = bpy.context.scene.world.node_tree

    def node(kind, op, *inputs):
        made = tree.nodes.new(kind)
        if op:
            made.operation = op
        for socket, given in zip(made.inputs, inputs):
            if isinstance(given, (int, float)):
                socket.default_value = given
            else:
                tree.links.new(given, socket)
        return made.outputs[0]

    def ramp(value, low, high):
        made = tree.nodes.new("ShaderNodeMapRange")
        tree.links.new(value, made.inputs["Value"])
        made.inputs["From Min"].default_value, made.inputs["From Max"].default_value = math.radians(low), math.radians(high)
        return made.outputs["Result"]

    part = tree.nodes.new("ShaderNodeSeparateXYZ")
    tree.links.new(tree.nodes.new("ShaderNodeTexCoord").outputs["Generated"], part.inputs[0])
    turn = node("ShaderNodeMath", "ARCTAN2", part.outputs[0], part.outputs[1])
    rise = node("ShaderNodeMath", "ARCSINE", part.outputs[2])
    west, east, low, high = VIEW
    image = tree.nodes.new("ShaderNodeTexImage")
    image.image, image.extension = bpy.data.images.load(path), "EXTEND"
    tree.links.new(node("ShaderNodeCombineXYZ", None, ramp(turn, west, east), ramp(rise, low, high)), image.inputs[0])
    edges = [ramp(turn, west, west + 2), ramp(turn, east, east - 2), ramp(rise, low, low + 2), ramp(rise, high, high - 2)]
    inside = edges[0]
    for edge in edges[1:]:
        inside = node("ShaderNodeMath", "MULTIPLY", inside, edge)
    base = tree.nodes["Background"].inputs["Color"]
    mix = tree.nodes.new("ShaderNodeMixRGB")
    tree.links.new(inside, mix.inputs[0])
    tree.links.new(base.links[0].from_socket, mix.inputs[1])
    tree.links.new(image.outputs[0], mix.inputs[2])
    tree.links.new(mix.outputs[0], base)
