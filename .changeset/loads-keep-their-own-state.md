---
"@ifc-lite/geometry": patch
"@ifc-lite/viewer": patch
---

Elements far from the origin keep their exact shape when the model is moved to the origin; thin parts no longer collapse. `CoordinateHandler.processMeshesIncremental` now counts a mesh's own origin when it decides whether a model without a reported coordinate frame lies far away. A second load on the same `GeometryProcessor` can no longer move a model that is still streaming: it is refused until the stream ends. A batch that is run again after an engine failure no longer adds elements twice, a large file whose records cannot be read now reports an error instead of loading empty, and the engine is rebuilt after it fails while streaming.
