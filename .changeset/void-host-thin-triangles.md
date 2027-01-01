---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

Walls with openings now stay closed when their shape contains very thin triangles. Cleanup before and after cutting keeps the thin parts the wall needs, and drops a repair that would change its volume.
