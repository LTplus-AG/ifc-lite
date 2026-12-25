---
'@ifc-lite/viewer': patch
---

Plan view wall and design-grid axes, 3D workplane bounds, semantic wall and grid snapping (including rebuilding snap sources when a mutation view is registered without bumping `mutationVersion`), skipped-grid-axis warnings, and read-only wall-join queries now read imported walls and grids on a freshly opened model without registering edit state (#15068).
