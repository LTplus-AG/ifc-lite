---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

Fix reversed triangles on small open faces far from the origin. When rounding hid which way a flat face without holes runs, its triangles could be turned over; the direction is now worked out exactly.
