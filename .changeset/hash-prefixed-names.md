---
"@ifc-lite/sdk": patch
"@ifc-lite/mcp": patch
---

Authored text starting with `#` that is not a STEP entity reference (for example a wall or storey named `#Nord`) was dropped when read back from the session overlay and could not be selected by name in `model_anonymize`. Both now treat only `#` followed by digits as an entity reference, matching STEP export and the other storey selectors.
