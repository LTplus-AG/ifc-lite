---
"@ifc-lite/viewer": patch
---

`?perf.gpuOnly` frees a model's shapes from memory again once the model is loaded. Drawings, exports, clash checks, section cuts and the measure tool no longer refuse a second model that joined a freed one, or a freed model that got a new element.
