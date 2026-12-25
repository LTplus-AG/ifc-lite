---
"@ifc-lite/viewer": patch
---

Undoing an added element also removes the placement, shape and containment records that were made for it, and redo brings them back. Before, they stayed in the model: a changes-only export counted them as changes, and a saved file could contain them. If something else uses one of those records by then, it stays and is still exported as a change. In a shared room, one step can now add more than 10,000 records.
