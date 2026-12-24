---
"@ifc-lite/viewer": patch
"@ifc-lite/renderer": minor
---

Repeated parts of an added model (drawn with GPU instancing) now move with the rest of the model when it is aligned to the open model's map position. Before, ordinary walls moved and repeated parts stayed at the model's old position, although the model was reported as aligned; the model's bounds left them out too. This covers models with the same and with different coordinate systems, a changed anchor, and models that have repeated parts only. Between different coordinate systems a repeated part keeps one transform while that is estimated to be within 1 mm; an element with a larger part is drawn as an ordinary mesh.

`@ifc-lite/renderer` adds `Renderer.setModelInstanceFrame(modelIndex, frame)` and `getScene().measureModelInstances(modelIndex, map, tolerance)`, `getScene().translateInstancedEntity(expressId, delta)`, `getScene().getInstancedEntitySource(expressId)`, `getScene().instancedSourceMove(expressId, delta)`, `getScene().getModelInstanceFrame(modelIndex)`, `emptyInstanceExtent`, `measureShardInstances` and `sourceDisplacement` to work with a frame before anything is drawn, and `materializeShardOccurrences` takes the frame as an optional last argument.
