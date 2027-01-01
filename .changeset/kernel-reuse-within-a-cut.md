---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

Slabs and walls with many openings load with less work. While an opening is cut, positions already worked out for a point or a face are now reused instead of calculated again. The geometry is unchanged.
