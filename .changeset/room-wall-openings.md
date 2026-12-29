---
"@ifc-lite/viewer": patch
"@ifc-lite/create": patch
---

Editors who join a shared room can place doors, windows and openings in walls, and openings in slabs, with a shared placement and readable body. In a room shared with an older version, an opening in a slab of the file is refused with a message to share the file again in a new room. A move of the wall or slab carries the opening. If the wall or slab is deleted or its body changes, the room keeps the hosted records for Undo and names the omitted item in the viewer and IFC export warnings. Material and type assignments remain editable after the room rebuilds.
