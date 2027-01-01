---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

Walls and other elements with openings now stay closed when a tiny part made only of very thin triangles touches them at a single point. Keeping that part used to stop the repair of the element before its openings are cut.
