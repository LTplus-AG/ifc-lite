---
'@ifc-lite/viewer': patch
---

Moving an IFC element now moves the elements placed relative to it in the viewer, including windows, doors and nested parts. Undo, redo and moves made in a shared room follow the same placement chain as the saved IFC file (#14992).
