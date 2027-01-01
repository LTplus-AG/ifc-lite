---
"@ifc-lite/export": minor
"@ifc-lite/cli": patch
"@ifc-lite/mcp": patch
"@ifc-lite/geometry": patch
---

Simplified elements stay in place in models far from the origin. `DemeshSession`, `ifc-lite simplify` and the MCP tool `model_simplify` wrote them to the wrong position, up to thousands of kilometres from the elements they left untouched. This affected models the engine moves towards the origin for meshing (coordinates beyond about 1 km, in older versions 10 km) and models whose geometry spreads over more than 10 km. It has been wrong since these functions exist: `@ifc-lite/export` 2.6.0, `@ifc-lite/cli` 0.20.0 and `@ifc-lite/mcp` 0.33.0.

If you simplified such a model, simplify it again from the original file. Files of models near the origin were right and come out unchanged.

**If you pass your own `meshes` to `DemeshSession`:** pass the new option `coordinateInfo` with them, from the `complete` event or the `process()` result of the same load. Nothing else is needed, and it is the fastest way. `originShift` is deprecated. The CLI, the MCP tool and sessions that mesh the file themselves need no change.

`simplify()` now throws an error instead of writing a wrong file when it cannot be sure where your meshes lie:

- Without `coordinateInfo` and `originShift`, when a load moves this model. To find out, the session meshes the file once.
- With a `coordinateInfo` that has no `wasmRtcOffset`, when the engine moves this model.
- With `originShift` alone, unless it is a shift along x only, the engine's own offset (`coordinateInfo.wasmRtcOffset`), or exactly the shift `process()` reports for this file, in Y-up or in Z-up axes.
- With an `originShift` that contradicts `coordinateInfo`.

Three uses gave a right file before and need a change now. If you never moved your meshes and the model is far from the origin, pass `coordinateInfo: { wasmRtcOffset: { x: 0, y: 0, z: 0 } }`. If you moved them by a shift of your own, or turned the `originShift` of a streamed load to Z-up yourself, pass the shift as `coordinateInfo: { originShift }` in Y-up axes, and next to it the engine's `wasmRtcOffset`, or zero if the engine never moved them. If you move meshes after loading them, for example to align several models, `coordinateInfo` has to include that move. The session cannot notice when it does not.
