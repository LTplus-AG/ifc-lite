---
"@ifc-lite/renderer": minor
"@ifc-lite/viewer": patch
---

Sloped faces of repeated parts are lit from the right side when a model was lined up with another one whose plan and height scales differ. This holds for the 3D view, exports and the photoreal view. The renderer exports `instanceNormalMatrix`, the matrix that turns the normals of a repeated part.
