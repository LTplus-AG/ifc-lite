---
"@ifc-lite/server-bin": patch
---

A swept solid, CSG primitive or boolean with survey coordinates of its own keeps its size on the server when its `IfcSite` is moved, if only by a height. The site is the frame of the model there, so its offset did not bring such a solid near the origin and its corners were rounded to the f32 grid. Its mesh now carries its position in `origin`, with vertices relative to it: read a vertex as `origin + position`.
