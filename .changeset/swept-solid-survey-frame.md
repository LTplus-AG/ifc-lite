---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

In models with a coordinate offset, solids keep their size when their own `Position`, profile or directrix lies more than 10 km out, as survey coordinates do, in any length unit: extrusions, tapered extrusions, revolved solids, swept disks, blocks, spheres, booleans of them and the openings cut into them. A 5 x 0.3 x 3 m wall drawn at Swiss grid coordinates came out as 3.75 m3 instead of 4.5, and a 0.2 m wall at UTM coordinates came out empty.

A single far solid among elements near the origin can still lose precision if the model gets no coordinate offset.

On the server the same holds when the `IfcSite` itself is moved, if only by a height, there also for face sets, breps and surface models. The server takes the site as the frame of the model, which leaves a body with survey coordinates of its own as far out as it was.

For users of the `ifc-lite-geometry` crate: if one element has several such bodies whose origins are 1 km or more apart, `process_element` and `process_element_with_voids` return an error, because one f32 mesh can't hold them all. The `*_parts` methods return every body.
