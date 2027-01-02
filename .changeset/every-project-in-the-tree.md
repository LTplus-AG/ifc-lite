---
"@ifc-lite/data": minor
"@ifc-lite/parser": minor
"@ifc-lite/create": patch
"@ifc-lite/export": patch
"@ifc-lite/lists": patch
"@ifc-lite/viewer": patch
"@ifc-lite/server-bin": patch
---

A file with several `IfcProject`s, such as two models merged into one, shows all of them in the spatial tree and the storey list, with the elevations of each in its own length unit. Only the first was shown. `SpatialHierarchy.laterProjects` holds the others and `spatialRoots` gives all of them; `projectLengthScales` gives the length unit of each. The IFC5 and Parquet exports and the lists cover the later projects too.
