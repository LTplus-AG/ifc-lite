# SPDX-License-Identifier: MPL-2.0
"""Read IFC-space vertices, project scale and spatial parents through IfcOpenShell."""
import json
import sys
from pathlib import Path
import ifcopenshell
import ifcopenshell.geom
from ifcopenshell.util.unit import calculate_unit_scale

settings = ifcopenshell.geom.settings()
settings.set("use-world-coords", True)
results = {}
for unit in ("m", "cm", "mm"):
    model = ifcopenshell.open(str(Path(sys.argv[1]) / (unit + ".ifc")))
    walls = {}
    for wall in model.by_type("IfcWall"):
        if wall.GlobalId in walls:
            raise ValueError("duplicate wall GlobalId")
        relation, = wall.ContainedInStructure
        shape = ifcopenshell.geom.create_shape(settings, wall)
        v = shape.geometry.verts
        walls[wall.GlobalId] = {
            "storey": relation.RelatingStructure.GlobalId,
            "corners": [v[i:i + 3] for i in range(0, len(v), 3)]
        }
    results[unit] = {"scale": calculate_unit_scale(model), "walls": walls}
print(json.dumps(results, allow_nan=False))
