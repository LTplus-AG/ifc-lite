---
"@ifc-lite/mutations": patch
"@ifc-lite/viewer": patch
---

Undo works for a quantity that was deleted and then written again (#14666). Before, the undo step was used up but the new value stayed, in the properties and in the saved file.

Such an edit is now recorded as `CREATE_QUANTITY` instead of `UPDATE_QUANTITY` without an old value. `replayQuantityMutation` can also undo a `CREATE_QUANTITY`, and it handles the records of earlier versions.
