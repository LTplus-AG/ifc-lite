# SPDX-License-Identifier: MPL-2.0
"""Example reader. Only this command needs IfcOpenShell."""
import json
from pathlib import Path

import ifcopenshell
import ifcopenshell.geom
from ifcopenshell.util.shape import get_volume

model = ifcopenshell.open(str(Path(__file__).with_name("solids.ifc")))
settings = ifcopenshell.geom.settings()
walls = []
for wall in model.by_type("IfcWall"):
    shape = ifcopenshell.geom.create_shape(settings, wall)
    walls.append({"step_id": wall.id(), "volume_m3": get_volume(shape.geometry)})
print(json.dumps({"reader": f"IfcOpenShell {ifcopenshell.version}", "walls": walls},
                 indent=2, allow_nan=False))
