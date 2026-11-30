---
"@ifc-lite/lists": patch
---

A list condition using `>`, `<`, `>=` or `<=` no longer reads a blank text
property (or a blank threshold) as the number 0, which made empty-valued
elements match conditions such as `< 5`.
