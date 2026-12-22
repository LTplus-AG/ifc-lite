---
'@ifc-lite/create': patch
'@ifc-lite/export': patch
'@ifc-lite/wasm': patch
---

Splitting or copying an element whose property set was edited in the session keeps the integers beyond 2^53 in that set. An untouched `IFCINTEGER(1234567890123456789)` was written to the new element as `IFCINTEGER(1234567890123456800)`. An integer property value set as text, such as `'1234567890123456789'`, is now written with exactly those digits.
