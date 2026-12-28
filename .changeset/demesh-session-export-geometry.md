---
"@ifc-lite/export": minor
---

Use `DemeshSession.getSimplifiedGeometry()` to include simplified geometry alongside other edits in one IFC export. The read-only snapshot works directly with `applySimplifiedGeometry()` without repeating simplification, and subgraph pruning now preserves replaced geometry still referenced by pending overlay entities or attribute edits. Simplifying a wall keeps pending edits to its openings, including changes to their host, placement or dimensions, and warns when the mesh may still contain the original cut.
