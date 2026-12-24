---
"@ifc-lite/wasm": patch
---

The export of large files with edits keeps the `Description` of an edited property set, and the `Description` and `MethodOfMeasurement` of an edited quantity set, as the normal export does. Before, both were written as `$` (#12371).
