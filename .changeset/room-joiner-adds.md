---
"@ifc-lite/viewer": patch
"@ifc-lite/data": minor
"@ifc-lite/create": patch
---

Someone who joined a shared room as an editor can now add walls, slabs, columns and other elements with the modelling tools, in the schema and units of the shared file and at the right place on their storey. Until now every tool refused with "no IfcGeometricRepresentationContext found". A room that was shared with an older version has to be shared again for that, and the tool says so.

`@ifc-lite/data`: a model rebuilt from a shared room says in `sharedFile` which STEP schema its file has and which records of it are at hand. The new `recordSchemaOf(store)` returns the schema that a model's records are written in.
