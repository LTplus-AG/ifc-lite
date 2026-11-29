---
"@ifc-lite/renderer": patch
---

Compact geometry (`compactGeom`, off by default) draws its pages in the same coordinate frame as the f32 path. Both paths put a vertex on the same lattice node, but the shader adds each batch's origin to its vertices in f32, so two origins round the same point differently, and the frame also enters the bucket path's lattice checks. Section cuts through coincident faces then came out differently (Holter's section view differed in 0.40% of pixels, now 0.03%). Each page now draws in its model's shared bucket frame. A stream that carries compact meshes takes that frame from the model's first mesh, which is the mesh the f32 path takes it from. A frame that is not on the page lattice keeps the store origin as before. Nothing changes with compact geometry off.
