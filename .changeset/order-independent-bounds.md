---
'@ifc-lite/geometry': patch
---

The bounds in a model's own coordinates no longer depend on which geometry batch arrives first. They now cover all vertices within the limits and every GPU-instanced element, so BCF viewpoints, camera fits and section ranges use the model's full extent. In a model moved to the origin, vertices 100 km or more out count as stray and are left out in every batch, unless the whole model lies out there; roads and railways of some tens of kilometres are kept whole.
