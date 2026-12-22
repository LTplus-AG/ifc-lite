---
"@ifc-lite/cli": patch
---

`diagnose-geometry --product` and `--type` no longer suggest that a product without a worst-host row has no failures. The row list holds only products with failed openings; other boolean failures are in the counts above it.
