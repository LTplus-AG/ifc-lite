---
"@ifc-lite/viewer": patch
---

A changes-only IFCX export no longer contains elements whose edits were undone or reverted. With no edits left, the export dialog and the assistant say that there are no pending changes to export, instead of writing a file.

Both changes-only exports, IFCX and JSON, now keep an edit that was undone and then redone, or whose Revert was undone, when a cost relationship edit clears the undo history afterwards. Undone appearance edits are left out completely. So is an added element that was undone or deleted again, and a deleted one that was restored. Undoing an edit in one model no longer hides the same restored edit in another, or in the same model once it is opened again. The JSON file holds one deletion per element, the last one.
