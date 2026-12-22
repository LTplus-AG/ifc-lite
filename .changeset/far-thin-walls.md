---
"@ifc-lite/server-bin": patch
"@ifc-lite/wasm": patch
---

A thin wall or sheet far from the rest of the model is cut correctly on the server. A 20 mm wall with a window, 50 km from another wall, came back with 0.118 m³ instead of 0.220 m³, and a 5 mm one was wrong from about 10 km on.

**If you read meshes from the server, check that you add `origin`.** A mesh whose bounding-box centre lies 1 km or more from the origin of the model's frame, on any axis, now carries its place in `origin`, with positions relative to it. Until now a server on default settings sent nearly all of them with absolute positions and a zero `origin`. Read every vertex as `origin + position`, added in f64: `origin` in JSON (left out when it is zero), `origin_x`, `origin_y` and `origin_z` in the Parquet mesh table. A reader that ignores it draws these meshes near the origin. Nothing changes for meshes nearer than 1 km, for the shared-shape and optimized layouts (`origin + R * position`, as before), or for the axes and units (Y-up metres). `@ifc-lite/server-client` hands `origin` on in `MeshData.origin`; it does not add it to `positions`.

The server's geometry caches move to `-json-v10`, `-parquet-v10`, `-parquet-v11` and `-parquet-optimized-v4`, because older entries can hold the wrong walls. Each file is parsed once more on its next upload; until then a request by hash or cache key alone answers as for an unknown file.

In the browser build, round, turned and other openings that are cut as a mesh are now also kept in a frame of their own from 1 km out. Their corners were rounded to the f32 grid there, 1 mm at 12 km, before the cut. Mesh `origin` values work as before.
