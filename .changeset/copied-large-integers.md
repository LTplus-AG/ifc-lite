---
'@ifc-lite/create': patch
'@ifc-lite/export': patch
'@ifc-lite/data': patch
'@ifc-lite/wasm': patch
---

A copied shape or quantity record keeps typed integers beyond 2^53 exactly. `IFCINTEGER(1234567890123456789)` was written back as `IFCINTEGER(1234567890123456800)`. A `{ typed }` attribute value can now carry such an integer as text, and its digits are written unchanged.
