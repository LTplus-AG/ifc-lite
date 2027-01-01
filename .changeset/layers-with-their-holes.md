---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

A wall layer that already has its holes is no longer cut again when the wall also has an opening that does not touch that layer, such as a groove in the plaster on the other side. The second cut changed nothing on purpose, but it was reported as a failed cut and made the layer slightly thicker (#15940).
