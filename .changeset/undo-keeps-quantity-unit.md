---
"@ifc-lite/mutations": major
"@ifc-lite/viewer": patch
---

Undoing an edit of a quantity that has its own unit in the file keeps that unit. Before, Undo removed it: 30 mm in a metre project was saved as `30.` without a unit and read as 30 m.

One case remains in the viewer: a quantity in a type's own set still loses its unit if you edit it twice and undo one of the two edits.

History records have the new optional fields `oldUnitFromFile`, `unitFromFile`, `oldUnitSiScale` and `unitSiScale`, and the new `MutablePropertyView.setQuantityInFileUnit` writes a value in the unit of the file.

**Breaking change.** `replayQuantityMutation` now throws before writing a quantity if the target cannot preserve the unit recorded with a new edit. Records from 5.4.0 and earlier lack the new unit metadata and replay as before.

Pass the view directly or forward its `setQuantityInFileUnit` method through your wrapper. Handle a refusal by reporting the affected quantity and leaving the edit unapplied.
