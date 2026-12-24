---
"@ifc-lite/mutations": minor
---

Replaying an edit journal no longer applies edits that were undone (#14640). When an unrecorded write (`skipHistory`, `restoreSetOverlay` or one of the `remove…Mutation` methods) undoes a recorded edit, its record in `getMutations()` now has `undone: true`, and a redo clears it. `exportMutations()` leaves these records out and `applyMutations()` skips them. The new `recordsInEffect(records)` lists the records that still count; a rename undone on one of several elements stays in effect on the others. `replayRecord(record, 'undo' | 'redo', write)` lets a host name the record that its writes undo or redo; otherwise the view compares values. `removeQuantityMutation(id, 'Q')` no longer removes the edits of a set named `Q:…`. The journal format is backward compatible: records have new optional fields, and earlier journals still import, but edits undone before an earlier version exported a journal cannot be recognised in it.
