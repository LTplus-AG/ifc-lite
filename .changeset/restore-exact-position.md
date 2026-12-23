---
"@ifc-lite/mutations": patch
"@ifc-lite/viewer": patch
---

A restored record now returns to its exact old position, also when the added records are not in id order and one of its old neighbours is still deleted. This also holds after a saved overlay state is opened again, and after two views are merged. Saved states get an optional `creationPositions` list, written only when a position differs from the express id. Older saved states still open, and older versions ignore the list and drop it when they save the state.

Adding a record that the view does not know with `restoreNewEntity` can now use up one more express id, so the next created record skips a number. This happens when the view cannot tell from the id alone that the record belongs last. That includes adding back records after undoing the compound edit that created them, also in their original order: each of them uses up one id. Putting a record back after a `clear()` inside the same compound edit uses up one id too. Undoing or redoing a single creation or deletion uses up none.

`clear()` inside a compound edit no longer hands out the ids of the records it removed. Undoing the edit brings those records back, and before this change two records could get the same id. A record created after such a `clear()` therefore gets a higher id than before. A `clear()` outside a compound edit still starts at the lowest free id.
