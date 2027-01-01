---
"@ifc-lite/export": minor
"@ifc-lite/cli": patch
"@ifc-lite/mcp": patch
"@ifc-lite/geometry": patch
---

Simplified elements stay in place in models far from the origin. `DemeshSession`, `ifc-lite simplify` and the MCP tool `model_simplify` wrote them to the wrong position, up to thousands of kilometres from the elements they left untouched. This affected models the engine moves towards the origin for meshing (coordinates beyond about 1 km, in older versions 10 km) and models whose geometry spreads over more than 10 km. It has been wrong since these functions exist: `@ifc-lite/export` 2.6.0, `@ifc-lite/cli` 0.20.0 and `@ifc-lite/mcp` 0.33.0.

If you simplified such a model, simplify it again from the original file. Files of models near the origin were right and come out unchanged.

If you pass your own `meshes` to `DemeshSession`, pass the new option `coordinateInfo` with them, from the `complete` event or the `process()` result of the load that produced them. `originShift` is deprecated, because it lacks the offset the engine applied. It still works for meshes without such an offset and is now read in the Y-up axes it was documented in. The session throws an error when `originShift` and `coordinateInfo` contradict each other, and when `coordinateInfo` is missing for meshes that lie near the origin although their IFC placements do not. It cannot notice a missing `coordinateInfo` when the large coordinates are in the geometry instead of the placements.
