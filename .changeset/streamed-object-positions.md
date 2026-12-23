---
"@ifc-lite/viewer": patch
---

Very large IFC files now show the objects that were missing because their position comes late in the file or uses points from its start. The viewer streams IFC files from 500 MiB, and its scan reads them once from front to back. It gave each object whose placement it could not follow a tile of its own at the origin, and at most 96 tiles are loaded. In a Revit export of 1.05 GB that hid most of the 91,066 affected objects of 127,019.

The scan now looks such placements up in the part of the file it has already read, or at its end. Objects whose position stays unknown share tiles, which load after the others.

Files opened before are scanned again once.
