---
"@ifc-lite/viewer": patch
"@ifc-lite/create": patch
---

Editors who join a shared room can place doors, windows and openings in walls with a shared placement and readable body. Only the person who shared the file can place openings in slabs. A wall move carries the opening. If the wall is deleted or its body changes, the room keeps the hosted records for Undo and names the omitted item in the viewer and IFC export warnings. Material and type assignments remain editable after the room rebuilds.
