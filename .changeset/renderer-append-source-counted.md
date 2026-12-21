---
"@ifc-lite/renderer": minor
---

`SceneContents.appendToBatches` accepts the optional `sourceCounted` argument that `Scene` already takes. Pass `true` for meshes that are not model geometry, such as an authoring preview: they are drawn but neither change `getTriangleCounts()` nor mark the count as incomplete.
