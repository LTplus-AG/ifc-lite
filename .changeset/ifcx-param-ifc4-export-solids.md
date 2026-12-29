---
'@ifc-lite/create': minor
'@ifc-lite/ifcx': minor
'@ifc-lite/cli': minor
---

Write extruded and revolved solids in the IFC4 and IFC4.3 export of IFCX files with ifcx-param data.

`exportParametricIfcx` takes an `evaluator`, and `ifcxParamEvaluator` in `@ifc-lite/ifcx` makes one of the package `ifcx-param`. Extrusions, blocks and revolutions become `IfcExtrudedAreaSolid` and `IfcRevolvedAreaSolid`; a body with a cut or union is written as a mesh, as a whole, and a notice names the operation. `ifc-lite convert --ifcx-mode products --ifcx-geometry solids` does the same on the command line. An occurrence that pins another definition than its type is now left out with a report, and a type no longer passes on its name, classification or IFC attributes to its occurrences.
