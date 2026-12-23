# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""Surfaces of the steel connection, seen from half a metre: iron-mica paint, zinc flake, marker paint."""
import bpy

import bolt_materials
from nodes import Graph


def _edges(g, radius, samples=8):
    """1 on outside corners, 0 on flats: how far a rounded normal leaves the real one."""
    bevel = g.tree.nodes.new("ShaderNodeBevel")
    bevel.samples = samples
    bevel.inputs["Radius"].default_value = radius
    dot = g.tree.nodes.new("ShaderNodeVectorMath")
    dot.operation = "DOT_PRODUCT"
    g.tree.links.new(bevel.outputs[0], dot.inputs[0])
    g.tree.links.new(g.normal, dot.inputs[1])
    return g.math("SUBTRACT", 1.0, dot.outputs["Value"]), bevel


def _inside(g, distance):
    """Occlusion within `distance`: 1 in tight corners."""
    ao = g.tree.nodes.new("ShaderNodeAmbientOcclusion")
    ao.samples = 8
    ao.inputs["Distance"].default_value = distance
    return g.math("SUBTRACT", 1.0, ao.outputs["AO"])


def painted_steel(name="PaintedSteel", maps=None):
    """Warm dark grey iron-mica paint, the colour and gloss of bolt_materials.mica_paint: sprayed, so slightly orange-peeled,
    brushed by hand along the welds, worn thin at corners, dust where nobody wipes. With the `maps` of the bolt stop the end plate
    carries what that stop shows on it: the red seal and the dirt round the washers, and no scratches of its own."""
    found = bpy.data.materials.get(name)
    if found:
        return found
    g = Graph(name)
    flat_x = g.math("GREATER_THAN", g.math("ABSOLUTE", g.nx), 0.7)
    # Strokes follow each member: along x on the beam, upright on the plate and the column.
    across = g.mix(flat_x, g.mix(g.upright, g.y, g.z), g.y)
    run = g.mix(flat_x, g.x, g.z)
    lane = g.add(across, g.mul(g.math("SUBTRACT", g.noise(9.0, 2), 0.5), 0.012))
    bristle = g.noise((1, 1, 1), 5, 0.65, g.join(g.mul(lane, 1150.0), g.mul(run, 9.0), g.mul(g.add(g.x, g.y), 2.0)))
    broad = g.noise((1, 1, 1), 3, 0.5, g.join(g.mul(lane, 190.0), g.mul(run, 3.5), 4.0))
    lap = g.ramp(g.noise((1, 1, 1), 2, 0.5, g.join(g.mul(lane, 26.0), g.mul(run, 7.0), 9.0)), 0.47, 0.53)
    peel = g.noise(430.0, 2, 0.45)
    # The stripe coat: a brush follows every weld before the gun covers the flats.
    brushed = g.ramp(g.add(_inside(g, 0.055), g.mul(g.math("SUBTRACT", g.noise(38.0, 3), 0.5), 0.35)), 0.10, 0.30, 0.10, 1.0)
    cloud = g.noise(6.0, 5, 0.6)
    flake = g.ramp(g.noise(5200.0, 1, 0.5), 0.62, 0.72)
    shade = g.mul(g.ramp(cloud, 0.3, 0.7, 0.88, 1.10), g.mix(brushed, 1.0, g.mul(g.mix(lap, 0.955, 1.04), g.mix(bristle, 0.93, 1.07))))
    paint = g.tint(g.blend(0.0, (0.085, 0.088, 0.092), (0.085, 0.088, 0.092)), shade)
    paint = g.blend(g.mul(flake, 0.32), paint, (0.26, 0.27, 0.28))
    # Wear: chips where hands, slings and spanners reach the corners.
    corner, bevel = _edges(g, 0.0019)
    # The ripples of a weld are no corners: nothing rubs there.
    weld = g.tree.nodes.new("ShaderNodeAttribute")
    weld.attribute_name = "strip"
    corner = g.mul(corner, g.math("SUBTRACT", 1.0, weld.outputs["Fac"]))
    ragged = g.add(corner, g.mul(g.math("SUBTRACT", g.noise(260.0, 5, 0.72), 0.5), 0.34))
    gate = g.ramp(g.noise(17.0, 3, 0.6), 0.38, 0.54)
    primer = g.mul(g.ramp(ragged, 0.16, 0.21), gate)
    bare = g.mul(g.ramp(ragged, 0.22, 0.28), gate)
    # A few scuffs and scratches on the flats.
    scratch = g.noise((1, 1, 1), 2, 0.4, g.join(g.mul(g.add(across, g.mul(run, 0.35)), 900.0), g.mul(run, 14.0), 2.0))
    hair = g.noise((1, 1, 1), 1, 0.3, g.join(g.mul(g.math("SUBTRACT", g.mul(run, 0.8), across), 1500.0), g.mul(g.add(run, across), 9.0), 6.0))
    scuff = g.math("MAXIMUM", g.mul(g.ramp(scratch, 0.72, 0.745), g.ramp(g.noise(11.0, 3), 0.54, 0.62)),
                   g.mul(g.ramp(hair, 0.77, 0.80), g.ramp(g.noise(7.0, 2, 0.5), 0.52, 0.60)))
    plate = g.mul(flat_x, g.math("LESS_THAN", g.x, 9.531)) if maps else 0.0
    scuff = g.mul(scuff, g.math("SUBTRACT", 1.0, plate))
    rust = g.mul(g.ramp(g.noise(300.0, 4, 0.7), 0.5, 0.64), g.mul(primer, 0.75))
    colour = g.blend(primer, paint, (0.235, 0.075, 0.045))
    colour = g.blend(bare, colour, (0.46, 0.45, 0.435))
    colour = g.blend(rust, colour, (0.17, 0.062, 0.022))
    colour = g.blend(g.mul(scuff, 0.55), colour, (0.30, 0.31, 0.32))
    # Dust: thick on ledges, a film on uprights, caught in the corners of the welds.
    ledge = g.ramp(g.nz, 0.35, 0.85)
    crease = g.mul(_inside(g, 0.018), 0.42)
    grit = g.mix(g.noise(1400.0, 2, 0.6), 0.55, 1.25)
    patch = g.ramp(g.noise(23.0, 5, 0.65), 0.32, 0.68, 0.55, 1.0)
    dust = g.mul(g.mul(g.add(g.mul(ledge, 0.34), g.add(crease, 0.02)), patch), grit)
    dust = g.math("MINIMUM", dust, 0.6)
    colour = g.blend(dust, colour, (0.27, 0.272, 0.27))
    rough = g.add(g.mix(g.mul(brushed, bristle), 0.42, 0.50), g.mul(g.math("SUBTRACT", cloud, 0.5), 0.12))
    rough = g.mix(g.mul(bare, 1.0), g.mix(primer, rough, 0.75), 0.33)
    rough, metal = g.mix(dust, rough, 0.95), g.mul(bare, g.math("SUBTRACT", 1.0, dust))
    gloss = 0.5
    if maps:
        shade, dull = bolt_materials.seat(g)
        colour, gloss = g.tint(colour, g.mix(plate, 1.0, shade)), g.mix(plate, 0.5, g.mul(dull, 0.5))
        colour, metal, rough, _ = bolt_materials.coat(g, maps, colour, metal, rough)
    g.set("Base Color", colour)
    g.set("Roughness", rough)
    g.set("Metallic", metal)
    g.set("Specular IOR Level", gloss)
    strokes = g.add(g.add(g.mul(bristle, 0.42), g.mul(broad, 0.55)), g.mul(lap, 0.22))
    height = g.add(g.mul(brushed, strokes), g.mul(peel, 0.24))
    height = g.math("SUBTRACT", height, g.add(g.mul(primer, 1.1), g.mul(scuff, 0.4)))
    bump = g.tree.nodes.new("ShaderNodeBump")
    bump.inputs["Distance"].default_value = 0.0002
    g.put(bump.inputs["Height"], height)
    g.tree.links.new(bevel.outputs[0], bump.inputs["Normal"])
    g.tree.links.new(bump.outputs[0], g.bsdf.inputs["Normal"])
    return g.material


def zinc_flake(name="ZincFlake"):
    """Fasteners as in the bolt stop: silver-grey zinc flake, darker in recesses, spanner marks on corners."""
    found = bpy.data.materials.get(name)
    if found:
        return found
    g = Graph(name)
    corner, bevel = _edges(g, 0.0009)
    speck = g.noise(1900.0, 3, 0.6)
    cloud = g.noise(120.0, 4, 0.6)
    colour = g.tint(g.blend(0.0, (0.52, 0.525, 0.53), (0.52, 0.525, 0.53)), g.mul(g.ramp(cloud, 0.3, 0.7, 0.80, 1.04), g.mix(speck, 0.88, 1.08)))
    grime = g.math("MINIMUM", g.mul(_inside(g, 0.006), g.ramp(g.noise(300.0, 4), 0.25, 0.65, 0.5, 1.2)), 0.8)
    colour = g.blend(grime, colour, (0.13, 0.115, 0.10))
    worn = g.mul(g.ramp(g.add(corner, g.mul(g.math("SUBTRACT", g.noise(700.0, 4, 0.7), 0.5), 0.3)), 0.16, 0.26), 0.85)
    colour = g.blend(worn, colour, (0.70, 0.69, 0.67))
    dust = g.mul(g.ramp(g.nz, 0.3, 0.9), 0.55)
    colour = g.blend(dust, colour, (0.36, 0.335, 0.30))
    g.set("Base Color", colour)
    g.set("Metallic", g.math("SUBTRACT", 1.0, g.math("MAXIMUM", grime, dust)))
    g.set("Roughness", g.mix(dust, g.mix(worn, g.mix(speck, 0.34, 0.52), 0.24), 0.95))
    bump = g.tree.nodes.new("ShaderNodeBump")
    bump.inputs["Distance"].default_value = 0.00004
    g.put(bump.inputs["Height"], g.add(speck, g.mul(cloud, 0.7)))
    g.tree.links.new(bevel.outputs[0], bump.inputs["Normal"])
    g.tree.links.new(bump.outputs[0], g.bsdf.inputs["Normal"])
    return g.material


def marker(name, colour, cover=0.92, place=None):
    """Paint-marker: opaque in the middle of the stroke, streaky where it runs dry. `place` gives the point in the building's metres
    where a scene has other units."""
    found = bpy.data.materials.get(name)
    if found:
        return found
    g = Graph(name)
    streak = g.noise((900.0, 900.0, 900.0), 3, 0.6, place(g) if place else None)
    # Dry streaks show the steel's paint colour instead of being transparent, so the stroke bakes as one surface.
    full = g.mul(g.ramp(streak, 0.26, 0.40, 0.25, 1.0), cover)
    g.set("Base Color", g.tint(g.blend(full, (0.085, 0.088, 0.092), colour), g.mix(streak, 0.86, 1.08)))
    g.set("Roughness", 0.55)
    return g.material
