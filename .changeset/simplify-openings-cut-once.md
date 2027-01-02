---
"@ifc-lite/export": patch
"@ifc-lite/cli": patch
"@ifc-lite/mcp": patch
---

Openings no longer cut a simplified wall a second time. When a wall and its openings were simplified together, as `ifc-lite simplify` and `DemeshSession` do for a whole model, the written file kept every opening with a shape. Programs that read the file cut it again out of a wall that already had the hole, and parts of walls could go missing. This is wrong since `@ifc-lite/export` 12.0.0, `@ifc-lite/cli` 0.59.0 and `@ifc-lite/mcp` 0.45.0. Simplify such files again from the original.

An opening that a window, a door or a property set refers to now stays in its wall, with its properties but without a shape, so windows and doors still lead to their wall. What is lost is the opening's own size: it can no longer be read from the simplified file. Before, simplifying only the wall separated such an opening from it.

The original now stays in place where a simplified shape would be wrong:

- An element whose openings cannot be verified at levels 1 to 4. The check requires closed meshes and convex opening solids. A warning counts skipped elements by reason.
- An element whose opening would be closed or partly filled by fewer triangles, at levels 1 to 4. It keeps the shape it has, which is that of the last level that worked if there was one. A simple wall with two windows, or with one round hole, can be affected. The opening used to cut the hole again, which it no longer does.
- An opening as long as an element it cuts keeps its original shape. Simplified on its own, it changed the hole.
- An opening with a pending edit to its shape. Its simplified shape replaced the edit.

A bounding box (level 5) has no holes, so the first two do not apply there. Such elements are listed as skipped with the reason `invalid-geometry`, and a warning names them. `report.strippedOpeningCount` counts an opening that stays without a shape as one, a removed opening and its relationship as two.

**If you pass your own `meshes` to `DemeshSession`:** elements with openings are simplified from the session's own load of the file, which has every opening cut out. The result describes the file, not the supplied mesh, and its colour comes from the file too. Before, a mesh loaded with `skipVoids` lost its holes, and one from before a window moved kept the old hole. This costs one load per session, also at level 5, and it takes as long as `process()`. Pass meshes from a load of exactly the bytes you pass, and load an exported file again before you simplify it. Pass the `geometryProcessor` that made the meshes to get curves in the same `tessellationQuality`.
