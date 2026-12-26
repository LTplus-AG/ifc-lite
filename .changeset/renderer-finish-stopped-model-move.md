---
"@ifc-lite/renderer": minor
---

If memory runs out while a whole model is moved (`setModelTranslation`), its shapes, their batches and their boxes now all stay at the old place or all stand at the new one. Whatever is still missing is finished by the next call, also when it names the same place. Before, such a call was skipped, part of the model stayed at its old place, and shapes that arrived in between could be drawn or picked in the wrong place (#14787).

`Scene.demoteCompact` can now be given the ids of the entities whose compact meshes are to be drawn from buckets again; without them it still moves every one.

`Scene.withEntityMoves` groups a synchronous edit of drawn and hidden meshes so retrying an interrupted move applies its displacement once. The scene also retries unfinished instance uploads at an unchanged model pose.
