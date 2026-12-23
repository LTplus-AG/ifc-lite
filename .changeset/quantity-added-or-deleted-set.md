---
"@ifc-lite/mutations": patch
"@ifc-lite/export": patch
---

`setQuantity` into a set of the file that was deleted in the session now starts a new set with only that quantity, as `setProperty` does; until now the value was neither shown nor saved. The quantities and units of the deleted set don't come back, and Undo leaves the set deleted. Deleting a set of the file now also clears the quantities added to it in the session. After a history with a deleted quantity was replayed with `applyMutations`, writing that quantity again can be undone, unless the file has it. An element with a colon in the name of a quantity set or a quantity stays as it was, because there an edit cannot always be assigned to one set. The export of a file no longer stops when a quantity set of a type object was deleted and then created again. A layer published after a property set or a quantity set was deleted and then edited again now removes the set's old members. Until now, writing one property into a deleted property set brought all its other properties back in the layer. `changeSetToOps` returns the `tombstone-component` before the `set-component`, so apply the ops in that order.
