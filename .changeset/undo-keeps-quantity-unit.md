---
"@ifc-lite/mutations": minor
"@ifc-lite/viewer": patch
---

Undoing an edit of a quantity that has its own unit in the file keeps that unit. Before, Undo removed it: 30 mm in a metre project was saved as `30.` without a unit and read as 30 m, without a warning.

The history record of such an edit now has the unit's symbol in `oldUnit` and the new `oldUnitFromFile: true`. The new `MutablePropertyView.setQuantityInFileUnit` writes a value and gives the quantity its unit from the file again; its record has `unitFromFile: true`. `replayQuantityMutation` calls it on the target. A target without it gets the unit's symbol. If the unit has no readable symbol, the replay throws, because a plain write would keep the unit of the undone edit.
