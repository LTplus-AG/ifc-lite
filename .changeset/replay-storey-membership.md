---
"@ifc-lite/viewer": patch
---

Undo and Redo now keep the STEP owner's downloaded IFC in sync when a joined editor moves a wall between two existing storey relationships. When someone else in the room edits one of those relationships, the whole move leaves the history, so Undo and Redo no longer put the wall on both storeys or on none.
