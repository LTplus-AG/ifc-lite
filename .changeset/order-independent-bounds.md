---
'@ifc-lite/geometry': patch
---

Model bounds no longer depend on which geometry batch arrives first. They now cover all vertices within the limits and every GPU-instanced element, so BCF viewpoints, camera fits and section ranges use the model's full extent. In a model moved to the origin, vertices more than 100 km out count as stray and are left out in every batch, unless the whole model lies out there; roads and railways of some tens of kilometres are kept whole.
