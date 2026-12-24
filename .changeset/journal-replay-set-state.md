---
"@ifc-lite/create": patch
"@ifc-lite/mutations": patch
---

Replaying an exported journal with `importMutations` now restores what a whole-set edit (`createPropertySet`, `deletePropertySet`, `createQuantitySet`) recorded in `setOverlay`, so a copied element gets its adjusted values and its deleted members stay deleted. An edited set copied beside a predefined set of the same name no longer makes the whole import fail, nor does a recorded detach that names a predefined set. An element that was deleted and restored is no longer deleted by the replay. Journals from earlier versions still import. A copy keeps a predefined set that a replayed detach names, since such a detach never applies.

Replaying, undoing or redoing a whole-set edit of a quantity set no longer changes the edits of a set whose name starts with the same text and a colon, such as `Q:Extra` beside `Q`. Where both can mean the same row, as with `Extra:A` of `Q` and `A` of `Q:Extra`, and in sessions saved by earlier versions, undo and redo work as before. One exception: a value that was written for one of the two sets and then removed under the name of the other can stay removed.

Where a set, or a member that the record names, has a colon in its name, another set could mean the same row. Unless the record marks the row as another set's, a replay then writes only the plain values of the record, as before, for property and quantity sets: a copied element with such a set does not get its adjusted values or deletions back.

An edit that was imported and exported again still replays only what the first session changed: `setOverlay.recorded` keeps its first recorded state. A record whose stored state cannot be used, for example because of a malformed row, is replayed from its own properties or quantities. Undoing the deletion of a whole set still leaves that deletion in the exported journal, as before.
