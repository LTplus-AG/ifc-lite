---
"@ifc-lite/viewer": patch
---

A turned model stays where it was turned when it is opened again and a model far from the origin is added after it. Before, it was drawn thousands of kilometres away as soon as the second model was added, a further step away every time, and that wrong position was saved. If the viewer finds such a wrong rotation among the saved positions, it leaves the model unturned and says so: turn the model once more. A model that still stands far away can be brought back with "Clear rotation" in the Reposition panel (#14889).
