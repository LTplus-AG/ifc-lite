---
"@ifc-lite/mutations": minor
---

Replaying an edit journal no longer applies edits that were undone (#14640). An undone edit now has `undone: true` in `getMutations()` until it is redone; `exportMutations()` leaves it out and `applyMutations()` skips it. The new `recordsInEffect(records)` lists the records that still count, and `replayRecord(record, 'undo' | 'redo', write)` lets a host name the record that its writes undo or redo. Earlier journals still import, but edits undone before an earlier version exported a journal cannot be recognised in it.

A replayed deletion of an ordinary set named `IfcxParam_Values` no longer hides the inputs of a parametric object (#14963). `replayQuantityMutation` now deletes a quantity again when it undoes a value that was set after the deletion. `removeQuantityMutation(id, 'Q')` no longer removes the edits of a set named `Q:…`.
