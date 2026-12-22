---
'@ifc-lite/geometry': patch
---

Model bounds no longer depend on which geometry batch arrives first. Later batches are now measured over every vertex, so BCF viewpoints, camera fits and section ranges use the model's full extent.
