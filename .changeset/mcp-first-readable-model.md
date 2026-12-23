---
"@ifc-lite/mcp": minor
---

`bsdd_search`, `bsdd_class` and `bsdd_property_sets` use a model the token may read. The viewer that opens at start shows a model the server's scope permits.

**For callers with `modelIds`:** when none of the loaded models is permitted, the three bSDD tools answer `MODEL_NOT_FOUND`, where they answered with any loaded model before. `MCPServer.maybeAutoOpenViewer` opens the first permitted model, and returns `null` when there is none. It took the first loaded model before.
