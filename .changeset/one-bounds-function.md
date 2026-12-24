---
"@ifc-lite/wasm": patch
---

The WASM engine is smaller: the function that measures the box around a mesh is in it once instead of once per place that uses it. Geometry results do not change.
