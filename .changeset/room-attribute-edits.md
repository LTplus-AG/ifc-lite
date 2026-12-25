---
"@ifc-lite/viewer": patch
"@ifc-lite/collab": minor
"@ifc-lite/collab-server": patch
---

A name, description or other attribute edited in a shared room now reaches everyone who joins later, and stays after the model is built again. It went into the room under a name that no model reads. Undo, redo and clearing an attribute reach them too, and a cleared attribute is also cleared in the IFC file they export. In rooms where an older version made such edits, those edits now count. The server's IFCX snapshots have them as well.

`@ifc-lite/collab` has two new functions: `readableSnapshot` puts such edits where an IFCX reader looks for them in a whole snapshot, and `withOlderAttributeEdits` does it for the attributes of one entity.
