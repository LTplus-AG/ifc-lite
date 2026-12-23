---
"@ifc-lite/export": patch
"@ifc-lite/wasm": patch
---

Write blank text in a numeric property as no value in the STEP export.

An edited Real or Integer property holding empty or blank text was exported as `IFCREAL(0.)` or `IFCINTEGER(0)`, a value nobody entered. It is now `$`, as text that is no number already was. A stated zero, also as the text `'0'`, is still written.
