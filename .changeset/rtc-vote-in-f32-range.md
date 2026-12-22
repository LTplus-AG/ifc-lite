---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

Elements placed too far out for a 32-bit float no longer decide the offset of a model that has elements at real places. If at least half of the sampled elements were that far out, the whole model was moved to them.
