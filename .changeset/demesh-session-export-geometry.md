---
"@ifc-lite/export": minor
---

Use `DemeshSession.getSimplifiedGeometry()` to include simplified geometry alongside other edits in one IFC export. The read-only snapshot works directly with `applySimplifiedGeometry()` without repeating simplification, and subgraph pruning now preserves replaced geometry still referenced by pending overlay entities or attribute edits. An opening moved to another wall by a pending edit is kept when its former or new wall is simplified, and the report warns about it.
