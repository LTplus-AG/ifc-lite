---
"@ifc-lite/data": patch
"@ifc-lite/parser": patch
"@ifc-lite/export": patch
"@ifc-lite/server-bin": patch
"@ifc-lite/viewer": patch
---

Elements a room, building or storey aggregates directly are listed under it (#14614).

- The spatial hierarchy read an element only from `IfcRelContainedInSpatialStructure`. One that a site, building, storey, room or facility part aggregates with `IfcRelAggregates`, and that nothing contains, was missing: after saving and reopening, an assembly changed to a room had lost its parts. It is now listed after the contained elements, once, and its storey is known.
- In the viewer the container's row and eye include it, and so do Isolate and the basket, before and after edits and when the model is restored from the cache. For a room, Isolate and the basket take the room and the elements it aggregates directly, with their parts. What a room only contains, such as its furniture, still stays out of both.
- A Site, building or storey that has geometry of its own, such as terrain, now takes that along in its eye and Isolate too.
- The viewer builds its saved copy of a model again the first time the model is opened.
- The Parquet export gives it a spatial row.
- The server lists it in `element_ids` and no longer as a node of the spatial tree.
