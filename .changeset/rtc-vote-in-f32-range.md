---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

The offset of a model is chosen from its first 50 usable elements. Those placed too far out for a 32-bit float no longer count when others among the 50 are at real places. If at least half of the 50 were that far out, the whole model was moved to them.
