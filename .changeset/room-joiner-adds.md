---
"@ifc-lite/viewer": patch
"@ifc-lite/data": minor
"@ifc-lite/create": patch
"@ifc-lite/rules": patch
"@ifc-lite/sdk": patch
---

Someone who joined a shared room as an editor can now add walls, slabs, columns and other elements with the modelling tools, in the schema and units of the shared file and at the right place on their storey. Until now every tool refused with "no IfcGeometricRepresentationContext found". Hosted openings, doors and windows cannot be placed by someone who joined a room yet (the person who shared the file can place them, and the tool says so). A room that was shared with an older version has to be shared again for that, and the tool says so. It says the same when a record that the element would refer to is no longer whole in the room.

The owner’s IFC export keeps explicit property units sent with a new element, including millimetres in a metre project. The viewer reports properties it cannot apply because of their unit.

`@ifc-lite/data`: a model rebuilt from a shared room says in `sharedFile` which STEP schema its file has and which records of it are at hand. The new `recordSchemaOf(store)` returns the schema that a model's records are written in.

`@ifc-lite/rules`: filters and rules read a new element in the schema of the shared file, so `InteriorOrExteriorSpace` of a space is found in an IFC2X3 model.

`@ifc-lite/create`: a flat roof in an IFC2X3 model gets its `ShapeType`, which IFC2X3 requires. Until now the attribute was missing and the exported file was not valid.
