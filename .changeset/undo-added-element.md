---
"@ifc-lite/viewer": patch
---

Undoing an added element now also removes the placement, shape and containment records that were made for it, and redo brings them back. Before, they stayed in the model: a changes-only export counted them as changes, and a saved file could contain them. In a shared room, undo and redo also restore the storey's placement. The spaces generated from walls are now one undo step.
