---
"@ifc-lite/mutations": minor
"@ifc-lite/export": patch
"@ifc-lite/parser": patch
---

Migrate pending property and quantity edits across set-record `Name` renames (including shared, type-owned, multi-hop, and round-trip renames), refuse local renames that would collide with another set's member of the same name while keeping undo/redo/import/remote-room renames non-refusable, and preserve live siblings that take the old name of a `renameProperty`-moved set.
