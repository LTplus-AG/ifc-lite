---
"@ifc-lite/renderer": patch
---

Measuring, snapping, section hover, and zoom-to-cursor stay responsive on large models with tens of thousands of repeated parts or dense meshes (such as terrain and curved geometry). Hover and surface picking now index repeated parts and large meshes on demand instead of scanning every part or triangle on each pointer move, while keeping small models on the direct scan and preserving identical hit selection, tie-breaking, visibility, section clipping, and edit updates.
