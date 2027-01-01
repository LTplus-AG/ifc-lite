---
"@ifc-lite/export": patch
"@ifc-lite/cli": patch
"@ifc-lite/mcp": patch
---

Openings no longer cut a simplified wall a second time. When a wall and its openings were simplified together, as `ifc-lite simplify` and `DemeshSession` do for a whole model, the written file kept every opening with a shape. Programs that read the file cut it again out of a wall that already had the hole, and parts of walls could go missing. This is wrong since `@ifc-lite/export` 12.0.0, `@ifc-lite/cli` 0.59.0 and `@ifc-lite/mcp` 0.45.0. Simplify such files again from the original.

An opening that a window, a door or a property set refers to now stays in its wall, with its properties but without a shape, so windows and doors still lead to their wall. What is lost is the opening's own size: it can no longer be read from the simplified file. Before, simplifying only the wall separated such an opening from it.

Three cases now leave the original in place instead of writing something wrong:

- A wall whose mesh does not show that its openings are cut out, for example after a load with `skipVoids`. It lost its holes before. A bounding box (level 5) has no holes either way.
- The openings of a wall that is not simplified. They were simplified on their own and changed the hole.
- An opening with a pending edit to its shape. Its simplified shape replaced the edit.

They are listed as skipped with the reason `invalid-geometry`. A warning names the uncut walls and the edited openings. `report.strippedOpeningCount` counts an opening that stays without a shape as one, a removed opening and its relationship as two.
