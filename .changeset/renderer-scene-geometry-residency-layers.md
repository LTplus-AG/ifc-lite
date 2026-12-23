---
"@ifc-lite/renderer": patch
---

Internal refactor: move the mesh registry, bucket keys and shared frames of `Scene` into `SceneGeometryLayer` (`scene-geometry-layer.ts`) and its GPU/host residency into `SceneResidencyLayer` (`scene-residency-layer.ts`). Rendering and the public API are unchanged.
