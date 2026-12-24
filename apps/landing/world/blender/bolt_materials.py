# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""Materials of the bolt still. levels/bolt/metal.ts computes the same numbers from the same maps: change both."""
import math
import os

import bpy

from bolt_scene import HOME, NEIGHBOURS
from nodes import Graph


def image_node(g, path, scale, turn=0.0, offset=(0.0, 0.0)):
    """A tiling data map laid by the surface UVs, which are in millimetres; `scale` is the tile in mm, one number or two."""
    tree = g.tree
    uv = tree.nodes.new("ShaderNodeUVMap")
    uv.uv_map = "UVMap"
    mapping = tree.nodes.new("ShaderNodeMapping")
    mapping.inputs["Location"].default_value = (*offset, 0)
    mapping.inputs["Rotation"].default_value = (0, 0, turn)
    # Images count V from the bottom, the page from the top: mirror V so both see the same picture.
    mapping.inputs["Scale"].default_value = (*(1 / k for k in (scale if isinstance(scale, tuple) else (scale, scale))), 1)
    flip = tree.nodes.new("ShaderNodeVectorMath")
    flip.operation = "MULTIPLY_ADD"
    flip.inputs[1].default_value, flip.inputs[2].default_value = (1, -1, 1), (0, 1, 0)
    node = tree.nodes.new("ShaderNodeTexImage")
    node.image = bpy.data.images.load(path, check_existing=True)
    node.image.colorspace_settings.name = "Non-Color"
    tree.links.new(uv.outputs[0], mapping.inputs[0])
    tree.links.new(mapping.outputs[0], flip.inputs[0])
    tree.links.new(flip.outputs[0], node.inputs[0])
    return g.split(node.outputs[0])


# Where the bolt is in the scene and how long a centimetre is there: about the origin in bolt.py, in the building in node.py.
FRAME = {"home": (0.0, 0.0, 0.0), "cm": 1.0}


def in_building():
    """To be called before the first material in a scene that has the building's own axes and metres."""
    FRAME.update(home=HOME, cm=0.01)


def place(g):
    """The shaded point in centimetres about the bolt."""
    node = g.tree.nodes.new("ShaderNodeVectorMath")
    node.operation = "SUBTRACT"
    node.inputs[1].default_value = FRAME["home"]
    g.tree.links.new(g.tree.nodes.new("ShaderNodeNewGeometry").outputs["Position"], node.inputs[0])
    scaled = g.tree.nodes.new("ShaderNodeVectorMath")
    scaled.operation = "SCALE"
    scaled.inputs["Scale"].default_value = 1 / FRAME["cm"]
    g.tree.links.new(node.outputs[0], scaled.inputs[0])
    return scaled.outputs[0]


COS38, SIN38 = math.cos(math.radians(38)), math.sin(math.radians(38))


def from_bolt(g, x, y, z, offset):
    """x, y and z of a point in the bolt's own frame in mm (see bolt_scene.place), weighed and added up."""
    dot = g.tree.nodes.new("ShaderNodeVectorMath")
    dot.operation = "DOT_PRODUCT"
    dot.inputs[1].default_value = (-10 * z, 10 * (SIN38 * y - COS38 * x), 10 * (SIN38 * x + COS38 * y))
    g.tree.links.new(place(g), dot.inputs[0])
    return g.add(dot.outputs["Value"], offset + 6.25 * z)


def coat(g, maps, base, metal, rough):
    """Torque seal: a film of paint in the surface itself, see bolt_textures.seal() and coat() in surface.ts."""
    tree = g.tree
    c, s = math.cos(math.radians(30)), 0.5
    u = from_bolt(g, -s / 8, c / 8, 0, 0.5 - 2.1 / 8)
    v = from_bolt(g, -c / 34, -s / 34, 1 / 34, 1 - (12.5 - 8) / 34)
    node = tree.nodes.new("ShaderNodeTexImage")
    node.image = bpy.data.images.load(os.path.join(maps, "bolt-seal.png"), check_existing=True)
    node.image.colorspace_settings.name, node.extension = "Non-Color", "CLIP"
    tree.links.new(g.join(u, v, 0.0), node.inputs[0])
    # Only the camera sees it: mirrored in the next face, its red would lie on bare steel like a glow.
    film = g.mul(g.split(node.outputs[0])[0], tree.nodes.new("ShaderNodeLightPath").outputs["Is Camera Ray"])
    hides, glaze = g.ramp(film, 0.35, 1.1), g.ramp(film, 0.05, 0.6)
    mirror = tree.nodes.new("ShaderNodeVectorMath")
    mirror.operation = "MULTIPLY"
    tree.links.new(base, mirror.inputs[0])
    tree.links.new(g.blend(glaze, (1, 1, 1), (0.62, 0.09, 0.08)), mirror.inputs[1])
    return g.blend(hides, mirror.outputs[0], (0.13, 0.0011, 0.0021)), g.mul(metal, g.math("SUBTRACT", 1.0, hides)), g.mix(film, rough, 0.50), film


def seat(g):
    """Shade and dirt round every washer on the plate: the share of light the paint still scatters, and of its gloss."""
    away = None
    for y, z in ((0.0, 0.0), *(at for at, _ in NEIGHBOURS)):
        far = g.tree.nodes.new("ShaderNodeVectorMath")
        far.operation = "DISTANCE"
        far.inputs[1].default_value = (0, y, z)
        flat = g.tree.nodes.new("ShaderNodeVectorMath")
        flat.operation, flat.inputs[1].default_value = "MULTIPLY", (0, 1, 1)
        g.tree.links.new(place(g), flat.inputs[0])
        g.tree.links.new(flat.outputs[0], far.inputs[0])
        away = far.outputs["Value"] if away is None else g.math("MINIMUM", away, far.outputs["Value"])
    away = g.math("MAXIMUM", g.add(g.mul(away, 10), -18.4), 0.0)
    near, wide = (g.mul(g.math("EXPONENT", g.mul(away, -1 / reach)), share) for reach, share in ((0.35, 0.62), (2.2, 0.20)))
    return g.math("SUBTRACT", g.math("SUBTRACT", 1.0, near), wide), g.ramp(away, 0.0, 16.0)


def slope_normal(g, du, dv, radius=0.0):
    """Turns slopes into a normal, on top of the rounding a real edge has."""
    tree = g.tree
    node = tree.nodes.new("ShaderNodeNormalMap")
    node.uv_map = "UVMap"
    n = g.join(g.mul(du, -1), g.mul(dv, -1), 1.0)
    unit = tree.nodes.new("ShaderNodeVectorMath")
    unit.operation = "NORMALIZE"
    tree.links.new(n, unit.inputs[0])
    code = tree.nodes.new("ShaderNodeVectorMath")
    code.operation = "MULTIPLY_ADD"
    code.inputs[1].default_value, code.inputs[2].default_value = (0.5,) * 3, (0.5,) * 3
    tree.links.new(unit.outputs[0], code.inputs[0])
    tree.links.new(code.outputs[0], node.inputs["Color"])
    if not radius:
        tree.links.new(node.outputs[0], g.bsdf.inputs["Normal"])
        return
    bevel = tree.nodes.new("ShaderNodeBevel")
    bevel.samples, bevel.inputs["Radius"].default_value = 12, radius * FRAME["cm"]
    tree.links.new(node.outputs[0], bevel.inputs["Normal"])
    tree.links.new(bevel.outputs[0], g.bsdf.inputs["Normal"])


def wear(g, radius):
    """1 where an edge is rounded, from how far the bevelled normal leans."""
    tree = g.tree
    bevel = tree.nodes.new("ShaderNodeBevel")
    bevel.samples, bevel.inputs["Radius"].default_value = 12, radius * FRAME["cm"]
    dot = tree.nodes.new("ShaderNodeVectorMath")
    dot.operation = "DOT_PRODUCT"
    tree.links.new(bevel.outputs[0], dot.inputs[0])
    tree.links.new(g.normal, dot.inputs[1])
    return g.ramp(dot.outputs["Value"], 0.995, 0.93, 0.0, 1.0)


def slope(g, channel):
    return g.mul(g.math("SUBTRACT", channel, 0.50196), 2.0)


def zinc(name, maps, marks=None, edge=0.03, bare_gain=1.0):
    """Hot-dip galvanised steel after a socket wrench has been at it. `marks`: "round" the raised marks on the head's top
    face, "on" for the marks themselves, whose shape is real; None for the sides, which carry the wrench's slips."""
    g = Graph(name)
    tone, polish, bloom = image_node(g, os.path.join(maps, "bolt-finish.png"), 32.0)
    au, av, ab = image_node(g, os.path.join(maps, "bolt-grain.png"), 8.0)
    bu, bv, bb = image_node(g, os.path.join(maps, "bolt-grain.png"), 21.0, offset=(0.37, 0.61))
    du = g.add(g.mul(slope(g, au), 0.55), g.mul(slope(g, bu), 0.5))
    dv = g.add(g.mul(slope(g, av), 0.55), g.mul(slope(g, bv), 0.5))
    bare = g.mul(g.math("MAXIMUM", g.mul(ab, 0.75), bb), bare_gain)
    shade = 1.0
    if marks:
        ru, rv, open_ = image_node(g, os.path.join(maps, "bolt-relief.png"), 30.0, offset=(0.5, 0.5))
        if marks == "round":
            du, dv = g.add(du, g.mul(slope(g, ru), 2.5)), g.add(dv, g.mul(slope(g, rv), 2.5))
        shade = g.ramp(open_, 0.2, 1.0, 0.45, 1.0)
    slip = 0.0
    if not marks and bare_gain == 1.0:
        su, sv, slip = image_node(g, os.path.join(maps, "bolt-wrench.png"), (41.1, 12.5))
        du, dv = g.add(du, slope(g, su)), g.add(dv, slope(g, sv))
    # The socket rides on the corners: bright right on the edge, patchy for a millimetre beside it.
    rub = g.math("MAXIMUM", wear(g, edge), g.mul(wear(g, edge * 4), g.ramp(polish, 0.35, 0.7)))
    oxide = g.mix(bloom, 0.10, 0.19)
    base = g.tint(g.blend(0.0, (0.52, 0.525, 0.53), (0.52, 0.525, 0.53)), g.mix(tone, 0.88, 1.12))
    base = g.blend(oxide, base, (0.40, 0.405, 0.405))
    metal = g.math("SUBTRACT", 1.0, g.mul(oxide, 0.6))
    rough = g.add(g.mix(polish, 0.43, 0.27), g.mul(oxide, 0.16))
    bright = g.math("MAXIMUM", g.mul(bare, 0.8), g.mul(rub, 0.7), clamp=True)
    base = g.blend(bright, base, (0.63, 0.62, 0.60))
    rough = g.mix(bright, rough, 0.20)
    if not marks and bare_gain == 1.0:
        base, rough = g.blend(g.mul(slip, 0.75), base, (0.63, 0.62, 0.60)), g.mix(g.mul(slip, 0.75), rough, 0.24)
    dust = g.mul(g.ramp(g.nz, 0.15, 1.0), g.mix(bloom, 0.05, 0.22))
    base = g.blend(dust, g.tint(base, shade), (0.33, 0.31, 0.28))
    metal = g.mul(metal, g.math("SUBTRACT", 1.0, dust))
    rough = g.mix(dust, rough, 0.8)
    base, metal, rough, film = coat(g, maps, base, metal, rough)
    calm = g.math("SUBTRACT", 1.0, g.mul(film, 0.7))
    du, dv = g.mul(du, calm), g.mul(dv, calm)
    g.set("Base Color", base)
    g.set("Metallic", metal)
    g.set("Roughness", rough)
    slope_normal(g, du, dv, edge)
    if not marks:
        # Rolled flats and a turned chamfer: the finish runs along U, so highlights stretch across it.
        along = g.tree.nodes.new("ShaderNodeTangent")
        along.direction_type, along.uv_map = "UV_MAP", "UVMap"
        g.tree.links.new(along.outputs[0], g.bsdf.inputs["Tangent"])
        g.set("Anisotropic", g.mul(g.math("SUBTRACT", 1.0, film), 0.45))
    return g.material


def mica_paint(name, maps, edge=0.0, seated=False):
    """Micaceous iron paint: dark warm grey, satin, with flakes that catch the light one at a time."""
    g = Graph(name)
    du, dv, flake = image_node(g, os.path.join(maps, "bolt-paint.png"), 24.0)
    if seated:
        # Dust keeps the paint dull round the washers, or its flakes mirror their sunlit rims as a white haze.
        shade, gloss = seat(g)
        flake = g.mul(flake, gloss)
        g.set("Specular IOR Level", g.mul(gloss, 0.5))
    cloud = g.ramp(g.noise(0.35, 5, 0.6), 0.3, 0.7, 0.86, 1.12)
    dust = g.mul(g.ramp(g.noise(1.7, 6, 0.7), 0.48, 0.8), 0.035)
    speck = g.ramp(g.noise(26.0, 2, 0.5), 0.76, 0.79, 0.0, 0.4)
    if seated:
        speck = g.mul(speck, gloss)
    base = g.tint(g.blend(0.0, (0.085, 0.088, 0.092), (0.085, 0.088, 0.092)), cloud)
    base = g.blend(g.mul(flake, 0.55), base, (0.30, 0.31, 0.315))
    base = g.blend(g.math("MAXIMUM", dust, speck), base, (0.30, 0.285, 0.26))
    metal, rough = g.mul(flake, 0.7), g.math("SUBTRACT", g.mix(cloud, 0.40, 0.50), g.mul(flake, 0.12))
    if seated:
        base, metal, rough, _ = coat(g, maps, g.tint(base, shade), metal, rough)
    g.set("Base Color", base)
    g.set("Metallic", metal)
    g.set("Roughness", rough)
    slope_normal(g, g.mul(slope(g, du), 0.6), g.mul(slope(g, dv), 0.6), edge)
    return g.material
