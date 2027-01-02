---
"@ifc-lite/export": minor
"@ifc-lite/cli": patch
"@ifc-lite/mcp": patch
"@ifc-lite/geometry": patch
---

Simplified elements stay in place in models far from the origin. `DemeshSession`, `ifc-lite simplify` and the MCP tool `model_simplify` wrote them to the wrong position, up to thousands of kilometres from the elements they left untouched. This affected models the engine moves towards the origin for meshing (coordinates beyond about 1 km, in older versions 10 km) and models whose geometry spreads over more than 10 km. It has been wrong since these functions exist: `@ifc-lite/export` 2.6.0, `@ifc-lite/cli` 0.20.0 and `@ifc-lite/mcp` 0.33.0.

If you simplified such a model, simplify it again from the original file. Files of models near the origin were right and come out unchanged.

**If you pass your own `meshes` to `DemeshSession`:** pass the new option `coordinateInfo` with them, from the `complete` event or the `process()` result of the same load, and the `geometryProcessor` that made them. `originShift` is deprecated. The CLI, the MCP tool and sessions that mesh the file themselves need no change.

Without a complete `coordinateInfo`, the session loads the file once and compares. If most of your meshes, moved back by the shift you stated, are not where the file puts them, it throws an error instead of writing a wrong file. Single elements without openings that lie elsewhere or have another size then keep their original shape, with a warning. An `originShift` alone keeps working and is read in the axes that fit the file better. If both fit about as well, that is an error. An `originShift` that differs from the one in `coordinateInfo` is an error, zero included.

Meshes that you changed or moved yourself after loading need a `coordinateInfo` with both shifts, `originShift` and `wasmRtcOffset`, that includes your move. The session trusts a complete `coordinateInfo`. If it is wrong, elements without openings are written to the wrong place.
