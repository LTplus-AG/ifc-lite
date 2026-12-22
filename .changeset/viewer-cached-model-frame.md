---
"@ifc-lite/viewer": patch
---

A model with repeated parts that opens from the local cache now lands in the right place when it is added to a scene with large coordinates. Before, its repeated parts could end up far away from the first model. Copies that an earlier version stored at another model's far position are recognised and read from the file again; all other cached models stay cached.
