---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

A small part of an element is now drawn even if each of its triangles is lower than 0.015 mm, such as a 1 mm disc drawn as 256 triangles. The cleanup of very thin triangles used to remove the whole part without a report.
