---
"@ifc-lite/viewer": patch
---

The "Changes only" JSON export keeps georeferencing edits after the undo history was cleared (#14814). Some edits, such as linking cost items, clear that history. The file then left out every earlier georeferencing edit without a word, although the edit was still in effect. An undone georeferencing edit stays out.

Undoing a move or rotation from the 3D placement editor no longer leaves an axis value behind that the file does not state.
