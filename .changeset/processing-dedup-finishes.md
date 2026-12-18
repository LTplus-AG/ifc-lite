---
"@ifc-lite/wasm": patch
---

Two products whose boolean items have identical content now each report a CSG failure when both drop that item; before, only one was counted (#14149). `ModelFinishes::is_empty` is now true for a model whose styles author only a colour, which also skips resolving the colour index for a join that could only return no finish (#14150).
