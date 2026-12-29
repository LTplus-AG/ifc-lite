---
"@ifc-lite/viewer": patch
---

In a shared room, undo and redo after the model is built again now also cover moving existing elements between storeys or under another element, deleting a container while moving its elements elsewhere, mixed actions that add or delete elements alongside property or move edits on existing ones, adding or removing a unit on a property, and whole-set edits following panel property edits. Redoing a storey deletion now refuses when someone else placed a new element in that storey through a relationship record, and restoring a temporarily held hosted creation no longer leaves an extra step-gone notice on the edit beneath it.
