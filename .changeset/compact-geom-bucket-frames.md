---
"@ifc-lite/renderer": patch
---

Compact geometry (`compactGeom`, off by default) draws pages in the same coordinate frame as the f32 path. The two paths already put every vertex on the same lattice node, but the shader adds each batch's origin to its vertices in f32, so two origins round the same point differently. That changed the screen-space normal of faces about a pixel wide (wall tops, parapets, railings), which section cut a fragment falls on, and which of two coincident faces wins the depth test. Each page now draws in its model's shared bucket frame, and a stream that carries compact meshes takes that frame from the model's first mesh, the mesh the f32 path takes it from. A frame off the page lattice keeps the store origin as before. Nothing changes with compact geometry off.
