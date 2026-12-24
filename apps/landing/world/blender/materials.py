# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""The building's materials, shared by every level that shows a part of it.

    import materials
    obj.data.materials.append(materials.concrete("board"))

Everything is mapped in world metres, so an element needs no UVs and neighbours line up. Each function returns
the same material when called again with the same arguments. Textures are CC0 and download on first use.
"""
import json
import os

import bpy

from nodes import Graph, polyhaven

with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "anchors.json"), encoding="utf8") as _f:
    ANCHORS = json.load(_f)
STOREY = ANCHORS["building"]["storeyHeight"]
BAY = ANCHORS["building"]["bay"]


def _once(build):
    """One material per set of arguments, however many scripts ask."""
    def cached(*args, **kwargs):
        key = "-".join([build.__name__, *map(str, args), *(f"{k}={v}" for k, v in sorted(kwargs.items()))])
        found = bpy.data.materials.get(key)
        return found if found else build(key, *args, **kwargs)
    cached.__doc__ = build.__doc__
    return cached


@_once
def concrete(name, form="panel", tone=1.0, wear=1.0):
    """In-situ concrete. `form`: panel (large sheets, tie holes), board (sawn boards, upright), slab (edges and
    soffits, joints on the grid), screed (ground floors). `wear` scales the water marks."""
    g = Graph(name)
    photo = g.image(polyhaven("concrete_wall_008"), 2.6)
    base = g.blend(0.42, (0.47, 0.455, 0.425), g.grade(photo, 1.25, 0.45))
    cloud = g.ramp(g.noise(0.55, 5, 0.6), 0.3, 0.7, 0.9, 1.07)
    mottle = g.ramp(g.noise(7.0, 6, 0.65), 0.25, 0.75, 0.94, 1.05)
    shade = g.mul(g.mul(cloud, mottle), tone)
    pores = g.ramp(g.noise(85.0, 2, 0.5), 0.69, 0.76)
    height = g.mix(0.35, 0.5, g.noise(24.0, 5, 0.6))
    joint = 0.0
    if form == "board":
        index, edge = g.cell(g.along, 0.104)
        seed = g.random(index, 3.0)
        grain = g.noise((1.0, 1.0, 0.045), 5, 0.7, g.join(g.add(g.mul(g.along, 95.0), g.mul(seed, 60.0)), 0.0, g.mul(g.z, 55.0)))
        shade = g.mul(shade, g.mul(g.ramp(seed, 0.0, 1.0, 0.89, 1.07), g.ramp(grain, 0.3, 0.7, 0.93, 1.05)))
        joint = g.mul(g.ramp(edge, 0.0015, 0.005, 1.0, 0.0), g.ramp(g.noise((3.0, 3.0, 1.2)), 0.35, 0.65, 0.25, 1.0))
        height = g.add(g.mul(grain, 0.45), g.mul(seed, 0.75))
        _, lift = g.cell(g.math("SUBTRACT", g.z, 1.55), STOREY)
        joint = g.math("MAXIMUM", joint, g.ramp(lift, 0.002, 0.006, 0.8, 0.0))
    elif form in ("panel", "slab"):
        pitch = BAY / 2 if form == "panel" else BAY
        panel, edge = g.cell(g.along, pitch)
        _, lift = g.cell(g.math("SUBTRACT", g.z, 1.7), STOREY)
        course = g.math("FLOOR", g.math("DIVIDE", g.math("SUBTRACT", g.z, 1.7), STOREY))
        shade = g.mul(shade, g.ramp(g.random(panel, course), 0.0, 1.0, 0.95, 1.035))
        joint = g.ramp(edge, 0.002, 0.007, 1.0, 0.0)
        if form == "panel":
            joint = g.math("MAXIMUM", joint, g.ramp(lift, 0.002, 0.007, 1.0, 0.0))
            across = g.math("SUBTRACT", pitch / 4, g.math("ABSOLUTE", g.math("SUBTRACT", edge, pitch / 4)))
            du = g.math("SUBTRACT", edge, pitch / 4)
            dv = g.math("SUBTRACT", lift, 0.6)
            radius = g.math("SQRT", g.add(g.mul(du, du), g.mul(dv, dv)))
            hole = g.mul(g.ramp(radius, 0.011, 0.016, 1.0, 0.0), g.upright)
            joint = g.math("MAXIMUM", joint, hole)
            del across
        joint = g.mul(joint, g.math("MAXIMUM", g.upright, 0.55))
    elif form == "screed":
        _, ex = g.cell(g.x, BAY)
        _, ey = g.cell(g.y, BAY)
        joint = g.ramp(g.math("MINIMUM", ex, ey), 0.002, 0.005, 0.9, 0.0)
        height = g.mul(height, 0.4)
    # Rain runs off each slab edge and leaves grey streaks that fade downwards; terraces dry in patches.
    below = g.math("FRACT", g.math("DIVIDE", g.math("SUBTRACT", 100 * STOREY - 0.001, g.z), STOREY))
    runs = g.noise((1.0, 1.0, 0.1), 5, 0.6, g.join(g.mul(g.along, 9.0), 4.0, g.mul(g.z, 5.0)))
    streak = g.mul(g.mul(g.ramp(runs, 0.5, 0.72), g.ramp(below, 0.0, 0.3, 1.0, 0.0)), g.upright)
    lip = g.mul(g.mul(g.ramp(below, 0.0, 0.03, 1.0, 0.0), g.ramp(g.noise(2.3), 0.35, 0.6)), g.upright)
    ponds = g.mul(g.ramp(g.noise(0.9, 5, 0.6), 0.5, 0.62), g.ramp(g.nz, 0.8, 0.9))
    dirt = g.math("MINIMUM", g.add(g.add(g.mul(streak, 0.42), g.mul(lip, 0.28)), g.mul(ponds, 0.2)), 0.6)
    colour = g.tint(base, shade)
    colour = g.blend(g.mul(dirt, wear), colour, (0.15, 0.145, 0.135))
    colour = g.blend(g.mul(pores, 0.45), colour, (0.12, 0.115, 0.105))
    colour = g.blend(g.mul(joint, 0.8), colour, (0.1, 0.097, 0.09))
    g.set("Base Color", colour)
    g.set("Roughness", g.mix(g.noise(11.0), 0.62, 0.86))
    g.set("Specular IOR Level", 0.35)
    dents = g.math("SUBTRACT", height, g.add(g.mul(joint, 1.6), g.mul(pores, 0.8)))
    g.bump(dents, 0.0035 if form == "board" else 0.002)
    return g.material


@_once
def larch(name, board=0.09, silver=0.25, gap=0.006, upright=True):
    """Larch boarding with open joints. `silver` is how far the weather has greyed it; upright=False lays it flat."""
    g = Graph(name)
    run, along = (g.z, g.along) if upright else (g.along, g.z)
    if not upright:
        along = g.mix(g.upright, g.y, g.z)
        run = g.mix(g.upright, g.x, g.along)
    index, edge = g.cell(along, board)
    seed, other = g.random(index, 7.0), g.random(index, 19.0)
    length = g.math("FLOOR", g.math("DIVIDE", g.add(run, g.mul(seed, 9.0)), 3.1))
    board_seed = g.random(index, length, 5.0)
    local = g.join(g.add(g.mul(along, 1.0), g.mul(seed, 3.7)), g.mul(other, 9.0), g.add(run, g.mul(board_seed, 23.0)))
    rings = g.noise((1.0, 1.0, 1.0), 4, 0.6, g.join(g.mul(g.add(along, g.mul(board_seed, 40.0)), 42.0), 0.0, g.mul(g.add(run, g.mul(seed, 50.0)), 0.9)))
    fibre = g.noise((1.0, 1.0, 1.0), 6, 0.75, g.join(g.mul(along, 420.0), g.mul(seed, 90.0), g.mul(run, 5.0)))
    dark = g.ramp(g.math("FRACT", g.mul(rings, 5.0)), 0.45, 0.95)
    knots = g.ramp(g.noise((14.0, 3.0, 2.2), 1, 0.4, local), 0.77, 0.82)
    wood = g.blend(dark, (0.50, 0.285, 0.135), (0.33, 0.155, 0.062))
    wood = g.blend(g.mul(knots, 0.75), wood, (0.11, 0.045, 0.02))
    wood = g.tint(wood, g.mul(g.ramp(board_seed, 0.0, 1.0, 0.78, 1.18), g.ramp(fibre, 0.25, 0.75, 0.86, 1.1)))
    weather = g.mul(g.ramp(g.add(g.noise((2.0, 2.0, 0.5)), g.mul(g.math("SUBTRACT", other, 0.5), 0.35)), 0.3, 0.75), silver * 1.7)
    wood = g.blend(g.math("MINIMUM", weather, 0.9), wood, (0.33, 0.30, 0.265))
    open_joint = g.ramp(edge, gap * 0.45, gap * 0.75, 1.0, 0.0)
    g.set("Base Color", g.blend(open_joint, wood, (0.012, 0.009, 0.007)))
    g.set("Roughness", g.mix(fibre, 0.55, 0.8))
    g.set("Specular IOR Level", 0.3)
    g.bump(g.math("SUBTRACT", g.add(g.mul(dark, 0.25), g.add(g.mul(fibre, 0.3), g.mul(board_seed, 0.6))), g.mul(open_joint, 3.0)), 0.002)
    return g.material


@_once
def oak(name, board=0.16):
    """Oiled oak floor and joinery, boards along x."""
    g = Graph(name)
    index, edge = g.cell(g.y, board)
    seed = g.random(index, 2.0)
    shift = g.join(g.add(g.x, g.mul(seed, 13.0)), g.y, g.z)
    _, end = g.cell(g.add(g.x, g.mul(seed, 2.2)), 2.2)
    photo = g.image(polyhaven("oak_wood_planks"), 1.6, at=shift)
    colour = g.tint(g.grade(photo, 1.1, 0.8), g.ramp(seed, 0.0, 1.0, 0.85, 1.12))
    joint = g.math("MAXIMUM", g.ramp(edge, 0.0006, 0.0018, 1.0, 0.0), g.ramp(end, 0.0006, 0.0018, 1.0, 0.0))
    g.set("Base Color", g.blend(g.mul(joint, 0.8), colour, (0.04, 0.025, 0.015)))
    g.set("Roughness", g.mix(g.noise(16.0), 0.34, 0.5))
    return g.material


@_once
def aluminium(name, tone="dark"):
    """Anodised aluminium: `dark` (bronze-grey frames) or `natural`."""
    g = Graph(name)
    g.set("Base Color", (0.105, 0.092, 0.078) if tone == "dark" else (0.62, 0.61, 0.59))
    g.set("Metallic", 1.0)
    g.set("Roughness", g.mix(g.noise((160.0, 160.0, 4.0), 3), 0.34, 0.46))
    return g.material


@_once
def steel(name, colour="graphite"):
    """Painted steel: graphite, red (oxide primer), white, or galvanised."""
    g = Graph(name)
    tones = {"graphite": (0.035, 0.036, 0.038), "red": (0.30, 0.045, 0.03), "white": (0.72, 0.71, 0.68), "galvanised": (0.46, 0.47, 0.48)}
    zinc = colour == "galvanised"
    spots = g.ramp(g.noise(38.0 if zinc else 5.0, 3), 0.3, 0.7, 0.8 if zinc else 0.94, 1.1 if zinc else 1.04)
    g.set("Base Color", g.tint(g.blend(0.0, tones[colour], tones[colour]), spots))
    g.set("Metallic", 1.0 if zinc else 0.0)
    g.set("Roughness", g.mix(g.noise(60.0, 2), 0.36, 0.5))
    g.bump(g.noise(420.0, 2), 0.0001)
    return g.material


@_once
def glass(name, tint="clear", surfaces=4):
    """Architectural glass that lets the sun through without caustics. `surfaces` is how many faces a ray meets on
    its way in: 4 for a modelled double pane, 1 for a single sheet that has to do the work of all of them."""
    g = Graph(name)
    tree = g.tree
    mix, clear, gloss = (tree.nodes.new(t) for t in ("ShaderNodeMixShader", "ShaderNodeBsdfTransparent", "ShaderNodeBsdfGlossy"))
    share = 1.0 / surfaces
    through = (0.80, 0.86, 0.835) if tint == "clear" else (0.5, 0.56, 0.54)
    clear.inputs[0].default_value = (*(c ** share for c in through), 1.0)
    gloss.inputs["Roughness"].default_value = 0.0
    # Panes are never flat: rollers and air pressure bow them by a fraction of a degree.
    wave = tree.nodes.new("ShaderNodeBump")
    wave.inputs["Distance"].default_value = 0.004
    wave.inputs["Strength"].default_value = 0.35
    g.put(wave.inputs["Height"], g.noise(0.9, 1, 0.3))
    # Schlick's reflectance, the same from either side of the sheet.
    facing = tree.nodes.new("ShaderNodeLayerWeight")
    facing.inputs["Blend"].default_value = 0.5
    grazing = g.math("POWER", facing.outputs["Facing"], 5.0)
    one = g.add(0.043, g.mul(0.957, grazing))
    g.put(mix.inputs[0], g.math("SUBTRACT", 1.0, g.math("POWER", g.math("SUBTRACT", 1.0, one), 4.0 * share)))
    tree.links.new(wave.outputs[0], gloss.inputs["Normal"])
    tree.links.new(clear.outputs[0], mix.inputs[1])
    tree.links.new(gloss.outputs[0], mix.inputs[2])
    tree.links.new(mix.outputs[0], tree.nodes["Material Output"].inputs["Surface"])
    return g.material


def _photo(name, asset, size, value=1.0, saturation=1.0, relief=0.01, macro=(0.85, 1.12)):
    """Ground from a CC0 scan with large-scale variation, so the tile does not show."""
    g = Graph(name)
    colour = g.grade(g.image(polyhaven(asset), size), value, saturation)
    turned = g.join(g.add(g.mul(g.x, 0.777), g.mul(g.y, 0.629)), g.math("SUBTRACT", g.mul(g.y, 0.777), g.mul(g.x, 0.629)), g.z)
    second = g.grade(g.image(polyhaven(asset), size * 1.37, at=turned), value, saturation)
    colour = g.blend(g.ramp(g.noise(0.8, 4), 0.42, 0.58), colour, second)
    g.set("Base Color", g.tint(colour, g.ramp(g.noise(0.25, 5, 0.6), 0.3, 0.7, *macro)))
    g.set("Roughness", 0.95)
    g.set("Specular IOR Level", 0.2)
    g.bump(g.image(polyhaven(asset, "Displacement"), size, data=True), relief)
    return g


@_once
def gravel(name, tone="light"):
    """Compacted limestone gravel: light (roofs, grey) or court (warm, walked on, darker where it stays damp)."""
    if tone == "light":
        return _photo(name, "gravel_floor_02", 1.6, 0.92, 0.6, 0.02).material
    g = _photo(name, "gravel_floor_02", 1.1, 1.0, 0.9, 0.012, (0.82, 1.1))
    colour = g.bsdf.inputs["Base Color"].links[0].from_socket
    damp = g.ramp(g.noise((0.18, 0.3, 1.0), 6, 0.62), 0.42, 0.66)
    colour = g.blend(1.0, colour, (1.0, 0.86, 0.66), "MULTIPLY")
    # Where people walk and the gardener's cart rolls: two ruts along each path of building_site.py, and scuffed patches.
    ruts = 0.0
    for across, along, places in ((g.x, g.y, (31.35, 32.75)), (g.y, g.x, (-18.4, -17.2))):
        sway = g.mul(g.math("SINE", g.mul(along, 0.21)), 0.16)
        for place in places:
            off = g.math("ABSOLUTE", g.math("SUBTRACT", g.math("SUBTRACT", across, place), sway))
            ruts = g.math("MAXIMUM", ruts, g.ramp(off, 0.05, 0.17, 1.0, 0.0))
    worn = g.mul(ruts, g.ramp(g.noise((0.5, 0.5, 1.0), 5, 0.6), 0.35, 0.6))
    scuffs = g.mul(g.ramp(g.noise((5.5, 5.5, 1.0), 3, 0.7), 0.56, 0.66), g.ramp(g.noise((0.35, 0.35, 1.0), 3), 0.42, 0.6))
    shade = g.math("SUBTRACT", g.mix(damp, 0.84, 0.60), g.add(g.mul(worn, 0.15), g.mul(scuffs, 0.10)))
    g.set("Base Color", g.tint(colour, shade))
    return g.material


def mown(g):
    """-1 or 1 for the stripes the mower leaves, 1.1 m wide and never quite straight."""
    lane = g.math("FLOOR", g.mul(g.add(g.y, g.mul(g.noise((0.08, 0.02, 1.0), 2), 0.7)), 1 / 1.1))
    return g.math("SUBTRACT", g.mul(g.math("PINGPONG", lane, 1.0), 2.0), 1.0)


@_once
def grass(name):
    """Mown lawn in summer, seen from a few metres up; add blades for close views."""
    g = _photo(name, "leafy_grass", 2.4, 0.8, 0.85, 0.03, (0.75, 1.15))
    colour = g.bsdf.inputs["Base Color"].links[0].from_socket
    green = g.blend(g.noise(0.35, 5), (0.050, 0.092, 0.022), (0.102, 0.138, 0.042))
    green = g.tint(green, g.add(1.0, g.mul(mown(g), 0.10)))
    g.set("Base Color", g.blend(0.72, colour, green))
    return g.material


@_once
def soil(name):
    """Planting beds: dark mulch."""
    return _photo(name, "forrest_ground_01", 1.8, 0.42, 0.7, 0.03).material


@_once
def paving(name, size=(0.6, 0.3), tone=1.0):
    """Cast concrete slabs in running bond with sand joints."""
    g = Graph(name)
    row, ey = g.cell(g.y, size[1])
    shifted = g.add(g.x, g.mul(g.math("FRACT", g.mul(row, 0.5)), size[0]))
    col, ex = g.cell(shifted, size[0])
    joint = g.ramp(g.math("MINIMUM", ex, ey), 0.0025, 0.006, 1.0, 0.0)
    seed = g.random(row, col)
    speck = g.ramp(g.noise(140.0, 3, 0.7), 0.3, 0.7, 0.86, 1.1)
    shade = g.mul(g.mul(g.ramp(seed, 0.0, 1.0, 0.86, 1.08), speck), g.ramp(g.noise(0.7, 5), 0.3, 0.7, 0.86, 1.08))
    colour = g.tint(g.blend(seed, (0.36, 0.35, 0.33), (0.40, 0.385, 0.355)), g.mul(shade, tone))
    g.set("Base Color", g.blend(g.mul(joint, 0.85), colour, (0.09, 0.083, 0.07)))
    g.set("Roughness", 0.85)
    g.bump(g.math("SUBTRACT", g.mul(seed, 0.4), g.mul(joint, 1.5)), 0.003)
    return g.material


@_once
def leaf(name, front="green", spread=0.12, far=0):
    """Leaves and grasses as thin sheets: they glow against the sun. Autumn tones by name; varies per loose part."""
    tones = {
        "green": ((0.085, 0.125, 0.03), (0.13, 0.15, 0.035)), "gold": ((0.42, 0.23, 0.03), (0.52, 0.33, 0.055)),
        "copper": ((0.30, 0.10, 0.025), (0.43, 0.17, 0.035)), "olive": ((0.13, 0.14, 0.045), (0.22, 0.19, 0.06)),
        "lawn": ((0.058, 0.112, 0.024), (0.108, 0.158, 0.044)),
        "linden": ((0.050, 0.092, 0.021), (0.098, 0.146, 0.034)), "plane": ((0.072, 0.120, 0.028), (0.122, 0.170, 0.046)),
        "spruce": ((0.043, 0.070, 0.057), (0.092, 0.126, 0.110)),
        "straw": ((0.40, 0.30, 0.15), (0.52, 0.41, 0.23)), "russet": ((0.22, 0.075, 0.035), (0.33, 0.13, 0.05)),
    }
    g = Graph(name)
    info = g.tree.nodes.new("ShaderNodeNewGeometry")
    island = info.outputs["Random Per Island"]
    lo, hi = tones[front]
    colour = g.blend(g.math("MINIMUM", g.mul(g.add(island, g.math("SUBTRACT", g.noise(1.3, 2), 0.5)), 1.0), 1.0, clamp=True), lo, hi)
    colour = g.tint(colour, g.ramp(island, 0.0, 1.0, 1.0 - spread * 2, 1.0 + spread))
    if front == "lawn":  # Dry and lush patches, a few strides across.
        colour = g.blend(g.ramp(g.noise(0.16, 6, 0.6), 0.38, 0.68), colour, g.blend(island, (0.088, 0.116, 0.032), (0.165, 0.165, 0.064)))
        colour = g.blend(g.mul(g.ramp(g.noise(0.55, 5, 0.6), 0.56, 0.68), 0.7), colour, g.blend(island, (0.034, 0.078, 0.022), (0.060, 0.112, 0.036)))
        colour = g.tint(colour, g.add(1.0, g.mul(mown(g), 0.09)))
    tree = g.tree
    mix, through = tree.nodes.new("ShaderNodeMixShader"), tree.nodes.new("ShaderNodeBsdfTranslucent")
    mix.inputs[0].default_value = 0.42
    g.set("Base Color", colour)
    g.set("Roughness", 0.55)
    g.set("Specular IOR Level", 0.3)
    g.put(through.inputs["Color"], g.grade(colour, 1.35, 1.15))
    tree.links.new(g.bsdf.outputs[0], mix.inputs[1])
    tree.links.new(through.outputs[0], mix.inputs[2])
    tree.links.new(mix.outputs[0], tree.nodes["Material Output"].inputs["Surface"])
    return g.material


@_once
def bark(name, kind="birch"):
    """Bark: birch (pale, dark lenticels), plane (grey plates fallen off yellow wood) or grey."""
    g = Graph(name)
    if kind == "plane":
        plates = g.ramp(g.noise((4.0, 4.0, 2.4), 3, 0.5), 0.47, 0.50)
        small = g.ramp(g.noise((9.0, 9.0, 5.0), 3, 0.5), 0.55, 0.57)
        colour = g.blend(plates, (0.34, 0.31, 0.19), (0.17, 0.155, 0.125))
        g.set("Base Color", g.blend(g.mul(small, 0.7), colour, (0.24, 0.24, 0.15)))
        g.set("Roughness", 0.8)
        g.bump(plates, 0.004)
        return g.material
    marks = g.ramp(g.noise((9.0, 9.0, 55.0), 4, 0.6), 0.56, 0.64)
    old = g.ramp(g.noise((20.0, 20.0, 6.0), 5, 0.7), 0.5, 0.7)
    pale = (0.46, 0.43, 0.385) if kind == "birch" else (0.075, 0.063, 0.053)
    colour = g.blend(g.mul(marks, 0.85), pale, (0.05, 0.04, 0.035))
    g.set("Base Color", g.blend(g.mul(old, 0.5), colour, (0.12, 0.1, 0.08)))
    g.set("Roughness", 0.85)
    g.bump(g.noise((30.0, 30.0, 8.0), 5), 0.006)
    return g.material


@_once
def plain(name, r, g_, b, roughness=0.8):
    """Plaster, textiles, paint: one colour with a trace of unevenness."""
    g = Graph(name)
    g.set("Base Color", g.tint(g.blend(0.0, (r, g_, b), (r, g_, b)), g.ramp(g.noise(2.5, 5), 0.3, 0.7, 0.95, 1.04)))
    g.set("Roughness", roughness)
    g.bump(g.noise(180.0, 2), 0.0004)
    return g.material


@_once
def photovoltaic(name):
    """Black solar glass: even cells of 0.16 m under fine silver lines, clean enough to mirror the sky."""
    g = Graph(name)
    (_, ex), (_, ey) = g.cell(g.x, 0.16), g.cell(g.y, 0.16)
    line = g.ramp(g.math("MINIMUM", ex, ey), 0.0012, 0.0024, 1.0, 0.0)
    g.set("Base Color", g.blend(g.mul(line, 0.5), (0.0085, 0.0105, 0.0160), (0.055, 0.058, 0.062)))
    g.set("Roughness", 0.13)
    return g.material


@_once
def corten(name):
    """Weathering steel after two winters: rust in orange and brown, run marks at the foot."""
    g = Graph(name)
    patch = g.ramp(g.noise(3.5, 7, 0.7), 0.3, 0.7)
    runs = g.noise((26.0, 26.0, 1.6), 5, 0.65)
    colour = g.blend(patch, (0.10, 0.038, 0.018), (0.215, 0.085, 0.032))
    g.set("Base Color", g.tint(colour, g.ramp(runs, 0.3, 0.7, 0.75, 1.15)))
    g.set("Roughness", 0.8)
    g.bump(g.noise(90.0, 5), 0.0006)
    return g.material


@_once
def voile(name, r=0.80, g_=0.77, b=0.71, open_=0.18):
    """Thin cloth: half the light passes, a little of it straight through the weave."""
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    tree = m.node_tree
    diffuse, through, clear = (tree.nodes.new(f"ShaderNodeBsdf{k}") for k in ("Diffuse", "Translucent", "Transparent"))
    for node in (diffuse, through):
        node.inputs[0].default_value = (r, g_, b, 1)
    cloth, weave = tree.nodes.new("ShaderNodeMixShader"), tree.nodes.new("ShaderNodeMixShader")
    cloth.inputs[0].default_value, weave.inputs[0].default_value = 0.5, open_
    for x, y in ((diffuse.outputs[0], cloth.inputs[1]), (through.outputs[0], cloth.inputs[2]), (cloth.outputs[0], weave.inputs[1]),
                 (clear.outputs[0], weave.inputs[2]), (weave.outputs[0], tree.nodes["Material Output"].inputs[0])):
        tree.links.new(x, y)
    return m


@_once
def lit(name, strength=6.0):
    """An opal diffuser that is switched on, warm white."""
    g = Graph(name)
    g.set("Base Color", (0.8, 0.8, 0.78))
    g.set("Emission Color", (1.0, 0.72, 0.45))
    g.set("Emission Strength", strength)
    return g.material


@_once
def poche(name):
    """What the section plane cuts, painted like a section model: the brand red #e30613, matt."""
    g = Graph(name)
    g.set("Base Color", (0.70, 0.0018, 0.0065))
    g.set("Roughness", 0.9)
    g.set("Specular IOR Level", 0.15)
    return g.material
