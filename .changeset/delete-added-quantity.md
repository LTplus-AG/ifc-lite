---
"@ifc-lite/mutations": patch
---

`deleteQuantity` now removes a quantity that the session added to a quantity set of the file. It used to return `null` and leave the quantity in the view and in the saved file, so cutting an opening into a roof could save out-of-date net areas and volumes. The other quantities of the set are kept, and Undo and Redo restore and remove it again.

After a whole quantity set was deleted, `deleteQuantity` of one of its quantities now returns `null` instead of recording a member deletion. That deletion replaced the set's deletion in the published changes, so the set's other quantities came back.
