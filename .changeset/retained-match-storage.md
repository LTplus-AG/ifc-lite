---
"@ifc-lite/wasm": patch
---

Retained face attribution now checks the product budget before expanding a triangle's list of matching source faces. The budget covers both buffers during growth and releases the old one immediately after the copy.
