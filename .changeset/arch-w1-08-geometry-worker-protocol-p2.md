---
"@ifc-lite/geometry": patch
---

Extract geometry worker message protocol types (`geometry-worker-protocol`) from `geometry.worker` and mesh-simplification/KMZ packing helpers (`mesh-simplify-kmz`) from `GeometryProcessor`, eliminating remaining `as unknown as` / `any` escape hatches and an unused static field with no public API change.
