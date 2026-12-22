---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": minor
---

Swept solids keep their size when their own `Position`, profile or directrix lies more than 10 km out, as survey coordinates do, in any length unit: extrusions, tapered extrusions, revolved solids, swept disks, blocks, spheres and booleans of them subtract the model offset in f64 before the vertices are narrowed to f32. A 5 x 0.3 x 3 m wall drawn at Swiss grid coordinates came out as 3.75 m3 instead of 4.5, and a 0.2 m wall at UTM coordinates came out empty.

On the server, a body that is still more than 10 km from the model's reference point after that offset, for example because the `IfcSite` itself is moved, now carries its place in the mesh's `origin`. Read a vertex as `origin + position`.

For users of the `ifc-lite-geometry` crate: if one element has several such bodies whose origins are 1 km or more apart, `process_element` and `process_element_with_voids` return an error, because one f32 mesh can't hold them all. The `*_parts` methods return every body.
