---
"@ifc-lite/wasm": patch
---

A boolean failure whose result is an empty mesh produced without consulting the CSG budget (such as an unsupported first operand) is now reported once per representation item. Before, structurally identical items on different products reported one failure between them (#14149). Every other boolean failure keeps exactly its previous counting. `ModelFinishes::is_empty` is now true for a model whose styles author only a colour, which also skips resolving the colour index for a join that could only return no finish (#14150).
