---
"@ifc-lite/renderer": minor
---

`Scene.retireDirectSnapshot()` hands a scene that is drawn from its stored copy over to its source meshes. The stored picture stays on screen until the next rebuild, which then frees it although its model is still present, and keeps the model's instanced shapes. Before, a rebuild with that model present always kept the stored picture, so its source meshes would have been drawn a second time beside it.
