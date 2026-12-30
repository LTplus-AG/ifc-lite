---
"@ifc-lite/viewer": patch
---

In a shared room, undo and redo of a modelling edit now reach everyone when the edit changed a value inside an existing record, such as the elevation of a storey, the material that a relationship refers to, or the list of elements it holds. Before, only edits that also added something were taken back for the others. These edits can also be undone and redone after the model was built again because of someone else's change, as long as nobody changed the same value or deleted what it refers to.
