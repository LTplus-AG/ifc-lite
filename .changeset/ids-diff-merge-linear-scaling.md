---
"@ifc-lite/ids-authoring": patch
---

Speed up large-pack IDS diffing, re-identification, patch generation, and three-way merging with identical results and ordering. Exact-key matching steps now use hash-indexed lookups with preserved tie-breaking, similarity matching precomputes facet keys once per unmatched node, patch reordering checks in-place indices directly instead of rescanning specifications and reallocating section arrays, and three-way merge list ordering, delete-versus-edit conflict grouping, and sidecar reconciliation use indexed lookups instead of scanning all nodes per entry.
