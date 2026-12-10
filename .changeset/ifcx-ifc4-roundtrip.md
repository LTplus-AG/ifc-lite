---
"@ifc-lite/export": minor
"@ifc-lite/cli": patch
---

Support native IFCX -> IFC4 STEP -> IFCX semantically lossless round-trip in `exportIfcxToStep` and `Ifc5Exporter({ preserveStep: true })`, writing schema-valid IFC4 STEP entities and native `IfcTriangulatedFaceSet` geometry referenced by `IfcLite_IfcxDocument` without duplicating mesh coordinates.
