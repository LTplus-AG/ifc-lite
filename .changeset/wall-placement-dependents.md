---
'@ifc-lite/viewer': patch
'@ifc-lite/export': patch
---

Typed position edits and drag handles carry parts placed relative to the edited IFC element, including windows, doors and nested parts. Undo, redo and moves received in a shared room follow the same placement chain as the saved IFC file (#14992).
