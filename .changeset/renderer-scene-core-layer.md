---
"@ifc-lite/renderer": patch
---

Internal refactor: move the state of `Scene` into a `SceneCore` base class (`scene-core.ts`) and its GPU-instancing methods into `SceneInstanceLayer` (`scene-instance-layer.ts`). Rendering and the public API are unchanged.
