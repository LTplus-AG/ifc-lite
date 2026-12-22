---
"@ifc-lite/wasm": patch
---

Extruded geometry keeps its outside facing out. A downward oblique `IfcExtrudedAreaSolid`, an `IfcMappedItem` whose operator mirrors, and an opening cut in a mirrored or downward host no longer come out of the mesher wound inward. This shows in geometry drawn from a type without occurrences, and in mirrored open surfaces, whose triangles now agree with their normals. A downward `IfcExtrudedAreaSolidTapered` starts from `SweptArea` and ends at `EndSweptArea` instead of the reverse. A very short but usable `ExtrudedDirection`, such as (0, 0, 1e-8), is accepted. A tapered solid whose two composite profiles together exceed 4,096 areas or 65,536 outline points is refused and counted as a dropped item; it used to be drawn without its taper.
