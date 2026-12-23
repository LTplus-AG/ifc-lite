---
"@ifc-lite/renderer": patch
---

Internal refactor: move the appearance editing of `Scene` into `SceneAppearanceLayer` (`scene-appearance-layer.ts`) and its bucket batch building into `SceneBatchLayer` (`scene-batch-layer.ts`). Rendering and the public API are unchanged.
