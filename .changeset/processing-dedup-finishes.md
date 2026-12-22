---
"@ifc-lite/wasm": patch
---

Structurally identical failed booleans on different products are now each reported. Before, they could report one failure between them (#14149). `ModelFinishes::is_empty` is now true for a model whose styles author only a colour, which also skips resolving the colour index for a join that could only return no finish (#14150).
