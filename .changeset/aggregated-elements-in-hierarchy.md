---
"@ifc-lite/data": patch
"@ifc-lite/parser": minor
"@ifc-lite/export": patch
"@ifc-lite/server-bin": patch
"@ifc-lite/viewer": patch
---

Elements a room, building or storey aggregates directly are listed under it (#14614).

- The spatial hierarchy read an element only from `IfcRelContainedInSpatialStructure`. One that a site, building, storey, room or facility part aggregates with `IfcRelAggregates`, and that nothing contains, was missing: after saving and reopening, an assembly changed to a room had lost its parts. It is now listed after the contained elements, once, and its storey is known.
- In the viewer the container's row and eye include it, and so do Isolate and the basket, before and after edits and when the model is restored from the cache. For a room, Isolate and the basket take the room and the elements it aggregates directly, with their parts. What a room only contains, such as its furniture, still stays out of both. Parts that are chained or shared are walked once.
- A Site, building or storey that has geometry of its own, such as terrain, now takes that along in its eye and Isolate too.
- The viewer builds its saved copy of a model again the first time the model is opened.
- An element that several relationships name belongs to one container or assembly: what contains it, else the first that aggregates it and is not its own part. Its storey, its rows and its Parquet row no longer change after an unrelated edit, and a part contained in another storey stays there when its assembly is changed to a room.
- A part whose own whole is on no storey takes the storey of the first other whole, as declared, that is on one.
- An element that a container only aggregates leaves the container's row when that aggregation is deleted.
- An element that only the project aggregates belongs to the project, with and without edits, so isolating the project includes it.
- The Parquet export gives it a spatial row, and so it does for an element that only a room on a storey holds. A storey outside the project gives no rows, with and without edits.
- The server lists it in `element_ids` and no longer as a node of the spatial tree. An element a container nests is listed too. A part, nested ones included, is on the storey of the whole it belongs to, by the same rule as in the parser. The `has_geometry` of a site, building, storey or room now says whether the record has a Representation, as `@ifc-lite/parser` does; it used to be the same for every record of the class. The data model key moves to `-datamodel-v17`, so the server parses a file again the next time a client uploads it.
