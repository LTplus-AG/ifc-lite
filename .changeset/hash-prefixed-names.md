---
"@ifc-lite/sdk": patch
"@ifc-lite/mcp": patch
---

Authored text starting with `#` that is not a STEP entity reference (for example a wall named `#Nord`) was dropped when read back from the session overlay, and `model_anonymize` refused storeys whose name started with `#`. The overlay now treats only `#` followed by digits as an entity reference, matching STEP export; in `model_anonymize`, `#` plus digits still selects an express id only, and any other `#`-prefixed storey selector matches an exact storey name (never a name fragment).
