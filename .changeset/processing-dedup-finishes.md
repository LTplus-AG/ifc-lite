---
"@ifc-lite/wasm": patch
---

A boolean failure whose result is an empty mesh (such as an unsupported first operand) is now reported once per representation item, when the element's CSG budget has not tripped. Before, structurally identical items on different products reported one failure between them (#14149). Every other failure is still reported once per content, as before, independent of the thread count. Results produced under a tripped per-element CSG budget keep their previous counting, including its existing dependence on element order when the budget is tiny. `ModelFinishes::is_empty` is now true for a model whose styles author only a colour, which also skips resolving the colour index for a join that could only return no finish (#14150).
