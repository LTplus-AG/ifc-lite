---
"@ifc-lite/mutations": patch
"@ifc-lite/create": patch
---

Four rare cases no longer lose track of a unit or an edit (#15116):

- A copy of a quantity no longer takes another unit of the same name when its own unit was deleted. It is saved without a unit, and the export warns.
- `replayQuantityMutation` refuses to write to a target without `setQuantityInFileUnit` if the unit's symbol means another size there.
- Resetting the unit of a renamed property no longer shows that of a predefined set with the name of its source.
- After `restoreSetOverlay`, edits of single members that the snapshot does not have are marked `undone`, so an exported journal leaves them out.
