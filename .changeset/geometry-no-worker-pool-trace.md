---
"@ifc-lite/geometry": patch
---

`processAdaptive` records a `geometry.noWorkerPool` milestone on its `trace` when a load takes a route without the geometry worker pool (small files, or no worker pool available). Loads without a trace are unchanged.
