---
"@ifc-lite/viewer": patch
"@ifc-lite/create": patch
---

Someone who joined a shared room as an editor can now add stairs and railings, in the schema and units of the shared file. Until now both tools refused with a message that they need an IFC2X3, IFC4 or IFC4X3 model, although the shared file was one. The owner's file gets the same stair, flight and railing as when the owner adds them. Their 3D shape is not drawn in the room yet: they are in the tree and in the owner's file.

`@ifc-lite/create`: a column can be placed on a grid that was added in a shared room, also after the model was built again from the room. Until now `gridIntersectionPlacement` did not find the axes of such a grid.
