---
"@ifc-lite/mutations": patch
---

Creating a property or quantity set again gives the same members in the list and in lookups such as `getPropertyValue`, also after undo, redo and replaying a journal (#14735). A set added in the session is replaced. A set shown from the file keeps its other members, because replacing it would delete file data.

A quantity that is set with `setQuantity` after its set from the file was deleted now starts a new set and is listed, as a property already was. Deleting a quantity set also clears the quantities that the session had added to it. Undoing a quantity that was written before the reader was installed no longer deletes the quantity of the file.
