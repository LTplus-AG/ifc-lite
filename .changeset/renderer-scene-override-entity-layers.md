---
"@ifc-lite/renderer": patch
---

Internal refactor: move the partial batches, colour overrides and textured meshes of `Scene` into `SceneOverrideLayer` (`scene-override-layer.ts`) and its entity removal, movement and placement into `SceneEntityLayer` (`scene-entity-layer.ts`). Rendering and the public API are unchanged.
