---
"@ifc-lite/server-client": patch
---

The example for `parse` now places each mesh at its `origin`. Without it, meshes far from the model's zero point were drawn in the wrong place.
