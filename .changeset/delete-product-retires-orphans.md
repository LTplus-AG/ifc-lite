---
"@ifc-lite/create": minor
"@ifc-lite/sdk": patch
"@ifc-lite/mcp": patch
"@ifc-lite/cli": patch
---

Deleting a wall, door or other product no longer leaves records that only it
used, each invalid in the exported file. Its shape, its placement, an opening
that voided it (with that opening's own shape and placement) and a material
layer set usage that only it was associated with are removed with it. A door
or window that filled the removed opening stays and only loses its fill
relationship. Undo of the delete restores every one of those records and redo
removes them again. `bim.store.removeEntity`, the MCP `entity_delete` tool, the
CLI and the viewer delete all go through the new `removeProductInStore`.
