---
"@ifc-lite/mutations": minor
"@ifc-lite/viewer": patch
---

Undoing an edit of a quantity that has its own unit in the file keeps that unit. Before, Undo removed it: 30 mm in a metre project was saved as `30.` without a unit and read as 30 m, without a warning.

One case remains in the viewer: a quantity in a type's own set still loses its unit if you edit it twice and undo one of the two edits.

The unit also stays when an edit changed the kind of the quantity (length to area) and a later edit is undone or redone, and in a quantity set created over the one in the file.

The history record of an edit now says when the quantity has the file's own unit: `oldUnitFromFile: true` with the unit's symbol in `oldUnit`, and `unitFromFile: true` with the symbol in `unit`. `oldUnitSiScale` and `unitSiScale` hold the unit's size, because a file may call 0.3 m a `FOOT`. The flags are `'unused'` while the quantity has another kind, which that unit does not fit. The new `MutablePropertyView.setQuantityInFileUnit` writes a value in the unit of the file, and `replayQuantityMutation` calls it on the target. If the record is replayed on another file, which states a different unit there or none, the recorded symbol is written as a named unit. If the recorded unit has no readable symbol, or its symbol would mean another size in that file, the replay throws before it writes the value. A target without the method gets the symbol, or an error if there is none.
