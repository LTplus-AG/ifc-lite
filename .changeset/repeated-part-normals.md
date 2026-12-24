---
"@ifc-lite/renderer": minor
"@ifc-lite/viewer": patch
---

Sloped faces of repeated parts are lit from the right side when a part is stretched unevenly, for example because its model was lined up with another one whose plan and height scales differ. This shows in the photoreal view, in streamed tiles and in exports; in the ordinary 3D view only when a part is stretched more than about 11 to 1. The renderer exports `instanceNormalMatrix`, the matrix that turns the normals of a repeated part.
