---
"@ifc-lite/viewer": patch
---

A guest of a shared room can no longer overwrite the owner's map coordinates with 0. This could happen in rooms that do not say where the model is on the map, because they were shared by an older version, or whose data on it is damaged: the guest's edit of one coordinate set the others to 0 for everyone, and an undo or redo could do the same. The viewer now refuses the edit and says what to do. If the data is missing, the guest can edit the position once the owner's file is attached. If the data is damaged, the file is not enough, since the position may have changed since: the owner has to edit the position once, or share the model again.

In a shared room, undoing a change of the map position can be redone again. Before, the undo cleared the redo history and reported a change by a collaborator.

When somebody else changes the map position of a shared room, or its data becomes unreadable, your own earlier position edits now also leave the Change sets panel and its export. Before, only their undo history was cleared.
