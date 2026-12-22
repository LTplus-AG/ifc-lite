---
"@ifc-lite/wasm": patch
---

Terrain beside a missing height sample keeps the triangle between the three samples that are left. Before, one of the two possible positions of the gap left the whole cell empty.
