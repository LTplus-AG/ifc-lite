---
"@ifc-lite/mcp": minor
"@ifc-lite/wasm": patch
---

`model_door_topology` accepts `door` to return one door with every authored boundary, so a page that lists fewer boundaries than `authored_boundary_count` can be followed up. The WASM `doorTopology` docs state that callers pass no endpoints or two positive space IDs.
