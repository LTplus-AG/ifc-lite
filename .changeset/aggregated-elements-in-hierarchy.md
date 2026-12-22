---
"@ifc-lite/parser": patch
"@ifc-lite/export": patch
"@ifc-lite/server-bin": patch
"@ifc-lite/viewer": patch
---

Elements a room, building or storey aggregates directly are listed under it (#14614).

- The spatial hierarchy read an element only from `IfcRelContainedInSpatialStructure`. One that a site, building, storey, room or facility part aggregates with `IfcRelAggregates`, and that nothing contains, was missing: after saving and reopening, an assembly changed to a room had lost its parts. It is now listed after the contained elements, once, and its storey is known.
- In the viewer the container's row and eye include it, and so do Isolate and the basket for a Site, building or storey, before and after edits and when the model is restored from the cache. Isolating a room still takes the room alone. A Site, building or storey that has geometry of its own, such as terrain, now takes that along too.
- The Parquet export gives it a spatial row.
- The server lists it in `element_ids` and no longer as a node of the spatial tree.
