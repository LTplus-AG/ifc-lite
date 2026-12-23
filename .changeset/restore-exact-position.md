---
"@ifc-lite/mutations": patch
"@ifc-lite/viewer": patch
---

A restored record now returns to its exact old position, also when the added records are not in id order and one of its old neighbours is still deleted. This also holds after a saved overlay state is opened again, and after two views are merged. Saved states get an optional `creationPositions` list, written only when a position differs from the express id. Older saved states still open, and older versions ignore the list.

Adding a record with `restoreNewEntity` that is new to the view and whose id does not place it last now uses up one more express id.

`clear()` inside a compound edit no longer hands out the ids of the records it removed. Undoing the edit brings those records back, and before this change two records could get the same id. A record created after such a `clear()` therefore gets a higher id than before. A `clear()` outside a compound edit still starts at the lowest free id.
