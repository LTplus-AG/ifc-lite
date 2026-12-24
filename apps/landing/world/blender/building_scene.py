# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""Puts the building, its materials and its fit-out together. Both `building.py` and `storey.py` start here."""
import json
import os

import bpy

import building_interior
import building_massing
import materials

HERE = os.path.dirname(os.path.abspath(__file__))
MODEL = os.path.join(HERE, "..", "..", "public", "world", "model")


def load_model():
    """The tessellated IFC model, one object per element with its attributes as custom properties."""
    path = os.path.join(MODEL, "terrace.glb")
    if not os.path.exists(path):
        print("[building] no terrace.glb, using the massing")
        return building_massing.build(), None
    bpy.ops.import_scene.gltf(filepath=path)
    objects = []
    for obj in list(bpy.context.selected_objects):
        if obj.type != "MESH":
            continue
        obj["ifc_type"] = obj.get("type", "")
        objects.append(obj)
    bpy.ops.object.select_all(action="DESELECT")
    for obj in objects:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = objects[0]
    bpy.ops.object.parent_clear(type="CLEAR_KEEP_TRANSFORM")
    bpy.ops.object.make_single_user(object=True, obdata=True)
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    bpy.ops.object.select_all(action="DESELECT")
    with open(os.path.join(MODEL, "terrace.json"), encoding="utf8") as f:
        return objects, json.load(f)


def finishes():
    """The model's material names and what they look like."""
    m, plain = materials, materials.plain
    metal = m.aluminium("natural")
    return {
        "Concrete fair-faced": m.concrete("slab"), "Concrete precast": m.concrete("board"), "Concrete core": m.concrete("panel"),
        "Aluminium anodised bronze": m.aluminium("dark"), "Aluminium mill": metal, "EPDM gasket": plain(0.01, 0.01, 0.01, 0.7),
        "Glass clear": m.glass(), "Glass edge spacer": plain(0.025, 0.026, 0.028, 0.5), "Larch cladding": m.larch(),
        "Oak oiled": m.oak(), "Plaster white": plain(0.78, 0.765, 0.73), "Linen curtain": m.voile(), "Screen fabric sand": m.voile(0.42, 0.37, 0.30),
        "Luminaire diffuser": m.lit(), "Steel powder coated": m.steel("graphite"), "Steel galvanised": m.steel("galvanised"),
        "Steel painted iron mica": plain(0.085, 0.088, 0.092, 0.45), "Weld seam painted": plain(0.085, 0.088, 0.092, 0.45),
        "Bolt zinc flake": m.steel("galvanised"), "Duct galvanised sheet": m.steel("galvanised"), "Duct return insulated": plain(0.05, 0.05, 0.052, 0.6),
        "Pipe painted red": plain(0.45, 0.02, 0.015, 0.4), "Copper pipe": metal, "Cable tray zinc": m.steel("galvanised"),
        "Cable sheath": plain(0.03, 0.03, 0.035, 0.5), "Roof membrane": plain(0.09, 0.09, 0.09, 0.8), "Roof gravel": m.gravel(),
        "Planter weathering steel": m.corten(), "Substrate": m.soil(), "Paver natural stone": m.paving(size=(0.8, 0.4)),
        "Air unit casing": plain(0.6, 0.61, 0.6, 0.45), "Photovoltaic glass": m.photovoltaic(),
    }


def dress(objects):
    """Replaces the model's flat colours. A name we do not know keeps its colour and is reported."""
    table, by_type = finishes(), {"IfcPlate": "Glass clear", "IfcCovering": "Larch cladding", "IfcMember": "Aluminium anodised bronze",
                                  "IfcRailing": "Steel powder coated", "IfcColumn": "Concrete precast", "IfcSlab": "Concrete fair-faced"}
    unknown = set()
    for obj in objects:
        if not obj.data.materials:
            obj.data.materials.append(table[by_type.get(obj["ifc_type"], "Concrete core")])
            continue
        for i, material in enumerate(obj.data.materials):
            name = material.name.split(".0")[0]
            if name in table:
                obj.data.materials[i] = table[name]
            else:
                unknown.add(name)
    if unknown:
        print(f"[building] no finish for {sorted(unknown)}")


def build(room):
    """Everything that is the house; `room` is the work folder of stop 4. Returns the IFC objects and the model's facts."""
    objects, facts = load_model()
    dress(objects)
    if facts:
        building_interior.build(facts, room)
    return objects, facts
