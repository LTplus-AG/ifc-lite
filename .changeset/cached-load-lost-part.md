---
'@ifc-lite/viewer': patch
---

Reopening a model from the cache no longer stops early, without properties and tree, when one of its parts is lost on the way to the graphics card. The viewer now also says that a part is missing when its upload failed, not only when it could not be read.
