---
"@ifc-lite/wasm": patch
---

A boolean failure whose result is an empty mesh (such as an unsupported first operand) is now reported once per representation item. Before, structurally identical items on different products reported one failure between them (#14149). A failure whose result is a non-empty mesh is still reported once per content, whatever the thread count, element order or per-element CSG budget, so N products sharing one mapped item with a non-empty failing result still report 1. `ModelFinishes::is_empty` is now true for a model whose styles author only a colour, which also skips resolving the colour index for a join that could only return no finish (#14150).
