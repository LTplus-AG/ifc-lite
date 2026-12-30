---
"@ifc-lite/parser": minor
"@ifc-lite/export": minor
"@ifc-lite/create": patch
"@ifc-lite/viewer": patch
---

Eliminate the first-edit reverse-reference scan stall on large IFC models by indexing per-block reference Bloom filters during off-thread block compression, carrying them through SharedArrayBuffer and OPFS snapshots, resolving reverse references on demand with early exit on shared leaves, keeping placement-dependent lookups scoped, and switching to one full scan once lookups by ID have cost as much, so deleting a storey or retiring a shape never reads the file once per record.
