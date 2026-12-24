---
"@ifc-lite/mutations": minor
"@ifc-lite/viewer": patch
---

Undoing an edit of a quantity that has its own unit in the file keeps that unit. Before, Undo removed it: 30 mm in a metre project was saved as `30.` without a unit and read as 30 m.

One case remains in the viewer: a quantity in a type's own set still loses its unit if you edit it twice and undo one of the two edits.

History records have the new optional fields `oldUnitFromFile`, `unitFromFile`, `oldUnitSiScale` and `unitSiScale`, and the new `MutablePropertyView.setQuantityInFileUnit` writes a value in the unit of the file.

Replaying such a record now throws before it writes, if the file or the target cannot take the recorded unit at its size. Before, the value was written in another unit without a word. Records from earlier versions replay as before.
