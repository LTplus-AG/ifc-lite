---
"@ifc-lite/viewer": patch
"@ifc-lite/create": minor
"@ifc-lite/mutations": minor
---

Someone who joined a shared room as an editor can now copy what was drawn in it, also after the room refreshes: with Duplicate, Paste, Array, Copy to storeys and Offset. A copy has its own shape, its doors, windows and openings, and its properties and quantities, and is in the owner's IFC export. Until now every copy was refused once the room refreshed, about a second after the last edit, and a wall with a door could not be copied at all. An element of the shared file, or one that was moved or turned in the room, is not copied, and a notice says why.

A grid drawn in a shared room stays visible in 3D after the room refreshes, and drawing snaps to its axes at the right place in files that are not in metres.

`@ifc-lite/create`: the copy functions read the elements that a model rebuilt from a shared room has records of, `extractGridAxesForStorey` uses the length unit of the shared file for such a model, and `addStoreyInStore` writes `Elevation` in the shared file's native length unit.

Earlier versions could not copy records rebuilt from a shared room. For these newly supported sources, `copyProductInStore`, `copyBatchInStore` and `copyToStoreysInStore` count each non-predefined property set, quantity set and their members once per copy before deduplication. If the total exceeds 50,000, the call throws and rolls back all its copies. Split large batches into smaller calls when individual copies fit. Each call starts with a fresh limit. Ordinary file records and elements still in the editor’s local overlay do not count toward it.

`@ifc-lite/mutations`: `StoreEditor.getSharedEntityRecord(id)` exposes one rebuilt room record for read-only relationship integrity checks.
