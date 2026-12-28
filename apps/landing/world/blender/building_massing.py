# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""A stand-in for the IFC model, built from anchors.json alone. Used for look development until the model exists.

Objects carry the same `ifc_type` property as the tessellated model, so the rest of the pipeline cannot tell.
"""
import json
import os

import bpy

with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "anchors.json"), encoding="utf8") as _f:
    B = json.load(_f)["building"]


def box(name, ifc_type, lo, hi, **props):
    x0, y0, z0 = lo
    x1, y1, z1 = hi
    verts = [(x, y, z) for z in (z0, z1) for y in (y0, y1) for x in (x0, x1)]
    faces = [(0, 2, 3, 1), (4, 5, 7, 6), (0, 1, 5, 4), (2, 6, 7, 3), (0, 4, 6, 2), (1, 3, 7, 5)]
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts, [], faces)
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    obj["ifc_type"] = ifc_type
    for key, value in props.items():
        obj[key] = value
    return obj


def _facade(storey, z, along, fixed, start, end, face):
    """One facade line: bays of glass between larch-clad panels, in frames. `face` is +1/-1 outwards."""
    objects = []

    def put(name, kind, a0, a1, d0, d1, z0, z1, **props):
        lo_d, hi_d = sorted((fixed + d0 * face, fixed + d1 * face))
        lo, hi = ((a0, lo_d, z0), (a1, hi_d, z1)) if along == "x" else ((lo_d, a0, z0), (hi_d, a1, z1))
        objects.append(box(f"{storey} {name}", kind, lo, hi, storey=storey, **props))

    count = max(1, round((end - start) / B["bay"]))
    width = (end - start) / count
    top = z + B["storeyHeight"] - B["slab"]
    for i in range(count):
        a = start + i * width
        solid = 0.85 if (i + int(z * 10)) % 3 else 1.55
        put(f"Boarding {i}", "IfcCovering", a, a + solid, -0.03, 0.03, z, top)
        put(f"Panel {i}", "IfcWall", a, a + solid, -0.3, -0.03, z, top)
        g0, g1 = a + solid, a + width
        for j, (p, q) in enumerate(((g0, g0 + 0.06), (g1 - 0.06, g1), ((g0 + g1) / 2 - 0.035, (g0 + g1) / 2 + 0.035))):
            put(f"Frame {i}{j}", "IfcMember", p, q, -0.12, 0.0, z, top)
        for j, (p, q) in enumerate(((z, z + 0.09), (top - 0.09, top))):
            put(f"Rail {i}{j}", "IfcMember", g0, g1, -0.12, 0.0, p, q)
        put(f"Glass {i}", "IfcPlate", g0, g1, -0.066, -0.06, z + 0.09, top - 0.09)
    return objects


def build():
    x0, y0, y1 = B["footprint"]["x"][0], *B["footprint"]["y"]
    inset_y, inset_x = B["facadeInset"]["southNorth"], B["facadeInset"]["eastWest"]
    objects = []
    storeys = B["storeys"]
    for i, s in enumerate(storeys):
        z, east, name = s["elevation"], s["eastEdge"], s["name"]
        top = z + B["storeyHeight"] - B["slab"]
        objects.append(box(f"{name} Slab", "IfcSlab", (x0, y0, z - B["slab"]), (east, y1, z), storey=name))
        bays = round((east - x0) / B["bay"])
        for b in range(bays + 1):
            x = x0 + b * B["bay"]
            a = min(max(x, x0 + 0.15), east - 0.15)
            for side, y in (("S", y0), ("N", y1)):
                lo, hi = sorted((y, y + (0.45 if side == "S" else -0.45)))
                objects.append(box(f"{name} Pier {side}{b}", "IfcColumn", (a - 0.15, lo, z), (a + 0.15, hi, top), storey=name))
        fx0, fx1, fy0, fy1 = x0 + inset_x, east - inset_x, y0 + inset_y, y1 - inset_y
        objects += _facade(name, z, "x", fy0, fx0, fx1, -1)
        objects += _facade(name, z, "x", fy1, fx0, fx1, 1)
        objects += _facade(name, z, "y", fx1, fy0, fy1, 1)
        objects += _facade(name, z, "y", fx0, fy0, fy1, -1)
        objects.append(box(f"{name} Core", "IfcWall", (-3.25, 0.2, z), (0, 4.6, top), storey=name))
        objects.append(box(f"{name} Partition A", "IfcWall", (3.15, fy0, z), (3.25, 0, top), storey=name))
        objects.append(box(f"{name} Partition B", "IfcWall", (0, 0, z), (fx1, 0.1, top), storey=name))
        if z > 0:
            for k, (lo, hi) in enumerate((((x0, y0 + 0.05), (east, y0 + 0.062)), ((east - 0.062, y0), (east - 0.05, y1)))):
                for h in (0.98, 0.52, 0.1):
                    objects.append(box(f"{name} Rail {k}{h}", "IfcRailing", (*lo, z + h), (*hi, z + h + 0.012), storey=name))
            posts = int((east - x0) / 0.13)
            for p in range(posts):
                x = x0 + 0.1 + p * 0.13
                objects.append(box(f"{name} Baluster S{p}", "IfcRailing", (x, y0 + 0.05, z), (x + 0.012, y0 + 0.062, z + 0.98), storey=name))
            for p in range(int((y1 - y0) / 0.13)):
                y = y0 + 0.1 + p * 0.13
                objects.append(box(f"{name} Baluster E{p}", "IfcRailing", (east - 0.062, y, z), (east - 0.05, y + 0.012, z + 0.98), storey=name))
        if i and storeys[i - 1]["eastEdge"] > east:
            before = storeys[i - 1]["eastEdge"]
            objects.append(box(f"{name} Terrace", "IfcSlab", (east, y0, z - B["slab"]), (before, y1, z), storey=storeys[i - 1]["name"]))
    last = storeys[-1]
    objects.append(box("Roof", "IfcRoof", (x0, y0, B["roof"] - B["slab"]), (last["eastEdge"], y1, B["roof"] + 0.25), storey="Roof"))
    return objects
