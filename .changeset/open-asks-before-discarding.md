---
"@ifc-lite/viewer": patch
---

Opening files in place of the open models no longer discards unexported changes without asking. This covers "Open" with one or several files, recent files, samples, scripts that open a model, the file input of the Layers panel, and loading the model again for a geometry setting. The viewer asks before it reads a file, and Cancel leaves the models and the changes as they are. It also stops with a message if a model is edited while the new file is read, and Retry after a failed load asks again.

This question, and the ones before loading a merged ref or adding an IFCX layer, now also count changes that no export can write, such as an edited schedule of an IFCX model.
