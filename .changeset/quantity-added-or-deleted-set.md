---
"@ifc-lite/mutations": patch
"@ifc-lite/export": patch
---

Two quantity edits are no longer lost. `deleteQuantity` now also deletes a quantity that was added in the session to a set of the file; until now it returned `null`, and the quantity was still shown and saved. `setQuantity` into a set of the file that was deleted in the session now starts a new set with only that quantity, as `setProperty` does; until now the value was neither shown nor saved. The quantities and units of the deleted set don't come back, and Undo leaves the set deleted. One case stays as it was: if a colon makes it unclear which of two sets a quantity belongs to (`Q` with `Part:Net`, `Q:Part` with `Net`), writing it does not start the deleted set again. Deleting a set of the file now also clears the quantities added to it in the session. In footprint roofs, a new opening now removes the net areas and volumes that a roof edit had written again after an earlier opening was deleted; before, the outdated values were saved. The export of a file no longer stops when a quantity set of a type object was deleted and then created again.
