---
"@ifc-lite/viewer": patch
---

Very large IFC files now find the position of many more objects whose placement comes late in the file or uses points from its start. The viewer streams IFC files from 500 MiB, and its scan reads them once from front to back. It gave each object whose placement it could not follow a tile of its own at the origin, and at most 96 tiles are loaded. In a Revit export of 1.05 GB that hit 91,066 of 127,019 objects, and in a streamed Archicad export of 66 MB all 15,318, of which 96 were shown.

The scan now looks such placements up in the part of the file it has already read, or at its end. All objects of both files get their position that way. The lookup reads at most 1 GiB again. Objects beyond that, and those in files whose numbers jump back and forth so much that a placement could be almost anywhere, still get a tile at the origin, as before. A tile whose objects need more than 32 MiB of mesh is shown in parts instead of not at all. How much of a model is visible at the same time still depends on the GPU memory, as before.

Files opened before are scanned again once.
