---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

Swept solids keep their size when their own `Position`, profile or directrix lies more than 10 km out, as survey coordinates do, in any length unit: extrusions, tapered extrusions, revolved solids, swept disks, blocks, spheres and booleans of them subtract the model offset in f64 before the vertices are narrowed to f32. A 5 x 0.3 x 3 m wall drawn at Swiss grid coordinates came out as 3.75 m3 instead of 4.5, and a 0.2 m wall at UTM coordinates came out empty.
