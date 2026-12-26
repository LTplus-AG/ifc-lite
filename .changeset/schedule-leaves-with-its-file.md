---
"@ifc-lite/viewer": patch
---

An edited or generated schedule no longer ends up in the next file. In a session without a registered model, opening another file kept the unsaved schedule edits of the first one: an export wrote them into the new file, or deleted the schedule the new file came with. Schedule, unsaved edits and undo history now leave together with their file.
