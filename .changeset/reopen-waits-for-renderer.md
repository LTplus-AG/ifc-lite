---
"@ifc-lite/viewer": patch
---

A file you opened before now opens from its stored copy even if the 3D view takes longer than three seconds to start. Until now the viewer then loaded the whole file again, although that could not show the model any sooner. If the 3D view cannot start, the file loads normally straight away.
