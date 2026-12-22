---
"@ifc-lite/wasm": patch
---

A lofted solid whose section turns or changes cross-fall between two stations now encloses the volume between its ruled surfaces. `IfcSectionedSolidHorizontal` and `IfcExtrudedAreaSolidTapered` split each twisted wall along one diagonal, which could make a thin bridge deck or course pass through itself; a twisted wall is now four triangles around its centre. Planar walls keep their two triangles.
