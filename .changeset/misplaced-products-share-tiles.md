---
"@ifc-lite/viewer": patch
---

A very large IFC file whose placements do not reflect where its geometry sits, such as a city model with every object at the origin, now shows the detailed objects around the camera. Until now such a file always loaded the same tiles, because tiles followed the order of the file and could each span the whole model.

When more than one in ten resolved products has a bounding box that extends over 16 m from its placement, the streaming scan sets these products aside and puts neighbours into the same tile, so that each tile has the bounds of what it draws. Other models keep their tiles. All files cached for streaming are scanned once more when they are opened again (manifest version 12).
