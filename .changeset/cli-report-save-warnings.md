---
"@ifc-lite/cli": patch
---

`ifc-lite derive-structural`, `ifc-lite generate-spaces`, and `ifc-lite storey` now report STEP export warnings instead of discarding them. Each warning is printed to stderr as `Warning: ...`, also under `--json`, whose document on stdout is unchanged.
