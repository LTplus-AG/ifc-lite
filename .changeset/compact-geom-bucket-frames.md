---
"@ifc-lite/renderer": patch
---

A model's batches now share a frame that does not depend on load order. The shared frame used to be the box centre of whichever mesh reached a batch first, and the worker pool's completion order decides that mesh. Views that depend on the frame, such as section cuts through coincident faces, could therefore differ between two loads of the same file: Holter's section view differed in 0.41% of its pixels. While a model has no shared frame, it now takes its own frame (0, 0, 0, plus any model translation) for geometry within 1,024 m of it, where f32 keeps 0.12 mm. Geometry farther away keeps the old rule, so a georeferenced overlay (#6894) is unchanged. Measured against the old rule, the new frame changes no more pixels than the old rule changed between its own loads.

Compact geometry (`compactGeom`, off by default) pages draw in the same frame. They used to draw in a store origin of their own, and the shader adds each batch's origin to its vertices in f32, so the same lattice node rounded differently.
