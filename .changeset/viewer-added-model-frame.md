---
"@ifc-lite/viewer": patch
---

A model added while the first one is still loading now lands in the right place. Before, a model with repeated parts, or one opened from the processing server, could end up far away from a first model with large coordinates, because it was added before the viewer knew where that model sits. It now waits for that position, then loads alongside the first model as before. This does not yet cover an added model that opens from the local cache.
