---
"@ifc-lite/mutations": minor
"@ifc-lite/viewer": patch
---

Undoing an edit of a quantity that has its own unit in the file keeps that unit. Before, Undo removed it: 30 mm in a metre project was saved as `30.` without a unit and read as 30 m, without a warning.

The history record of such an edit now has the unit's symbol in `oldUnit` and the new `oldUnitFromFile: true`. `replayQuantityMutation` uses the target's `removeQuantityMutation`, if it has one, to bring back a unit that has no readable symbol.
