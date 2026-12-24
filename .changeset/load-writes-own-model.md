---
"@ifc-lite/viewer": patch
---

When the geometry of a file could not be loaded while its data was still being read, that data could replace the data of another open model: the model then showed the elements and properties of the wrong file. A file's data now only goes into its own model.

When a model that failed to load is added again while it is the active one, the viewer now shows the newly loaded data.
