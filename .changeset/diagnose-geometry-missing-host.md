---
"@ifc-lite/cli": patch
---

`diagnose-geometry --product` and `--type` no longer suggest that a product without a worst-host row has no failures. The row list holds only the top products with failed openings; the counts above it include all boolean failures.
