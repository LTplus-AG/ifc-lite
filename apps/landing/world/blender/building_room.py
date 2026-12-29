# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""The corner room of stop 4 as stops 2 and 3 show it: the same things in the same places, with fewer faces.

`space_props.py` and `space_shell.py` say what stands in the room, here it only gets lighter. Everything is marked
`fitout: room`. Its materials are called `room shell ...` when their light goes into the atlas (they carry a picture) and
`room trim ...` when it goes into the corners.
"""
import json
import os

import bpy
from mathutils import Matrix

import parts
import space_bake
import space_kit
import space_props
import space_shell

with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "anchors.json"), encoding="utf8") as _f:
    ROOM = json.load(_f)["room"]
# Faces allowed per thing, by the start of its name; the room itself has BUDGET in space.py.
BUDGET = {"desk_lamp_arm_01": 1500, "potted_plant_02": 4000, "planter_pot_clay": 400, "Coat": 1800, "CardModel": 2400, "modern_arm_chair_01": 2500,
          "metal_stool_02": 1400, "Model": 120, "Bin": 160, "Roll": 60}
# Metres added under the sheets on the table: nearer than GAP in coplanar.py, the table would give way to them.
RAISED = {"SheetSection": 0.003, "SheetDetail": 0.003, "SheetPlan": 0.005}
# Smaller than a pixel from here.
TINY = ("stationery_supplies", "measuring_tape_01", "Cup", "Drink", "ScaleRuler", "LampCord", "CoatHook")
PICTURED = ("Floor", "TableTop", "Sheet")
# The boards of all rooms lie at one height (`shade` in src/world/levels/building/materials.ts), a little higher than those of the room itself.
LIFT = 0.0065


def is_room(space):
    """Whether a space of terrace.json is the room of stop 4."""
    return space["storey"] == ROOM["storey"] and abs(space["min"][0] - ROOM["x"][0]) < 0.05 and abs(space["max"][1] - ROOM["y"][1]) < 0.05


def at_window(obj):
    """Whether something outside hangs before the glass of the room."""
    corners = [obj.matrix_world @ v.co for v in obj.data.vertices]
    return min(p.x for p in corners) > ROOM["x"][0] and max(p.y for p in corners) < ROOM["y"][1]


def build(work):
    """`work` is the folder of stop 4, with its textures and models."""
    space_kit.TEX["dir"] = os.path.join(work, "tex")
    floor, heater = space_shell._floor()
    top = floor.data.vertices[0].co.z
    floor.data.transform(Matrix.Translation((0, 0, LIFT)))
    # Its bars stand clear of the boards here too, so they are higher.
    heater.data.transform(Matrix.Translation((0, 0, top + LIFT)) @ Matrix.Diagonal((1, 1, 1.8, 1)) @ Matrix.Translation((0, 0, -top)))
    lining = space_shell._lining(0)
    for obj in lining:
        # Its light is kept at the corners, and those at its ends lie hidden in the posts.
        for longest in (1.0, 0.3):
            parts.shorten(obj, longest)
    objects = []
    for obj in [floor, heater] + lining + space_props.build(work):
        if obj.name.startswith(TINY):
            bpy.data.objects.remove(obj)
            continue
        objects.append(obj)
        space_bake.realise(obj)
        for name, faces in BUDGET.items():
            if obj.name.startswith(name):
                space_bake.decimate(obj, faces, name == "CardModel")
        if obj.name in RAISED:
            obj.data.transform(Matrix.Translation((0, 0, RAISED[obj.name])))
        obj["fitout"], obj["storey"] = "room", ROOM["storey"]
        finish = "shell" if obj.name.startswith(PICTURED) else "trim"
        for slot in obj.material_slots:
            _name(slot.material, finish)
    print(f"[room] {len(objects)} things, {sum(len(o.data.polygons) for o in objects)} faces")
    return objects


def _name(material, finish):
    if material.name.startswith("room "):
        return
    material.name = f"room {finish} {material.name}"
    # Leaves are cards cut out by a picture; light at the corners has no use for the cut.
    if material.node_tree and (bsdf := next((n for n in material.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)):
        for link in list(bsdf.inputs["Alpha"].links):
            material.node_tree.links.remove(link)
        bsdf.inputs["Alpha"].default_value = 1.0
