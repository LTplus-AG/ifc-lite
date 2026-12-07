---
"@ifc-lite/renderer": patch
---

Skip redundant `refreshPlacementBounds` on no-op `Renderer.setModelTranslation`, `Renderer.setPointClouds`, `Renderer.setPointCloudTranslation`, and `Renderer.setPointCloudTransform` calls, and keep overlay bounds syncs from shrinking snapshot-seeded camera bounds or invalidating perspective RTE pick snapshots, preventing spurious drops of in-flight GPU pick readbacks.
