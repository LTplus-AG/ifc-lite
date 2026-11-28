---
"@ifc-lite/renderer": patch
---

`Scene.setModelTranslation` and `Scene.setModelRotation` no longer move a model's compact pages to buckets when the placement they are given is the one the model already has. A viewer that re-sends unchanged placements on every geometry update used to decode the model's compact meshes once the scene had a device (a second load in the same page), and those f32 meshes then pulled every compact group sharing their buckets off its pages. A real move or turn still moves them as before. Scenes without compact geometry behave exactly as before.
