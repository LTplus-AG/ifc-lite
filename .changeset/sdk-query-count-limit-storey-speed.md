---
"@ifc-lite/sdk": minor
---

Counting, paging and listing elements and finding the storey of an element with `bim.query()` and `bim.storey()` are much faster on large models. A query backend may offer the new optional methods `count` and `storey`; without them the results come from the existing methods.
