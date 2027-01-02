# SPDX-License-Identifier: MPL-2.0
"""Read the generated files through IfcOpenShell's schema-aware objects."""
import json
import sys
from pathlib import Path
import ifcopenshell

def inspect(path):
    model = ifcopenshell.open(str(path))
    rows = []
    for kind in ('IfcWall', 'IfcBeam'):
        for obj in model.by_type(kind):
            relation, = obj.ContainedInStructure
            pset, = (r.RelatingPropertyDefinition for r in obj.IsDefinedBy
                     if r.is_a('IfcRelDefinesByProperties') and r.RelatingPropertyDefinition.Name == 'Bench')
            values = {p.Name: p.NominalValue.wrappedValue for p in pset.HasProperties}
            rows.append(dict(GlobalId=obj.GlobalId, type=obj.is_a(), Name=obj.Name,
                             storey=relation.RelatingStructure.GlobalId, Mark=values['Mark'], Factor=values['Factor']))
    return rows

print(json.dumps(dict(version=1, cases={k: inspect(Path(sys.argv[1]) / (k+'.ifc'))
                                      for k in ('base','renumbered','reassigned')})))
