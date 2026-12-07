---
"@ifc-lite/renderer": minor
---

Add optional `preservePerspectivePick` option to `Camera.setSceneBounds` and guard non-finite/inverted bounds; skip redundant `refreshPlacementBounds` on no-op `Renderer.setModelTranslation`, `Renderer.setPointClouds`, `Renderer.setPointCloudTranslation`, and `Renderer.setPointCloudTransform` calls, and keep overlay bounds syncs from shrinking snapshot-seeded camera bounds or invalidating perspective RTE pick snapshots.
