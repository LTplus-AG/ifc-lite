---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

Round faces of advanced breps now join their neighbours without cracks. A face on a cylinder or on a surface of revolution is drawn between the points of its own edges, so the solid closes, and a cylinder is divided only round its axis, which saves most of its triangles.

Faces on cones, spheres and tori in advanced breps are now curved. They were drawn as the flat polygon of their edges, so a dome was a disc, the bend of a pipe was cut short, and a whole ball was missing.
