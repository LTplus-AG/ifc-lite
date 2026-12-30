---
"@ifc-lite/viewer": patch
"@ifc-lite/create": minor
"@ifc-lite/mutations": minor
---

Someone who joined a shared room as an editor can now copy what was drawn in it, also after the room refreshes: with Duplicate, Paste, Array, Copy to storeys and Offset. A copy has its own shape, its doors, windows and openings, and its properties and quantities, and is in the owner's IFC export. Until now every copy was refused once the room refreshed, about a second after the last edit, and a wall with a door could not be copied at all. An element of the shared file, or one that was moved or turned in the room, is not copied, and a notice says why.

A grid drawn in a shared room stays visible in 3D after the room refreshes, and drawing snaps to its axes at the right place in files that are not in metres.

`@ifc-lite/create`: the copy functions read the elements that a model rebuilt from a shared room has records of, `extractGridAxesForStorey` uses the length unit of the shared file for such a model, and `addStoreyInStore` writes `Elevation` in the shared file's native length unit.

In a shared room, `copyProductInStore` and `copyBatchInStore` throw and roll back the whole operation if the source property and quantity sets and their entries exceed 50,000 in total. Each call starts with a fresh budget, including when it reuses the same editor.

`@ifc-lite/mutations`: `StoreEditor.getSharedEntityRecord(id)` exposes one rebuilt room record for read-only relationship integrity checks.
