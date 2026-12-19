---
"@ifc-lite/wasm": patch
---

A boolean failure whose result is not cached (an empty mesh, such as an unsupported operand, or a tripped CSG budget) is now reported once per representation item. Before, structurally identical items on different products reported one failure between them (#14149). A failing result that is cached is still reported once per content, whatever the thread count, and N products sharing one mapped failing item still report 1. `ModelFinishes::is_empty` is now true for a model whose styles author only a colour, which also skips resolving the colour index for a join that could only return no finish (#14150).
