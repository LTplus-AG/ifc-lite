---
"@ifc-lite/viewer": patch
"@ifc-lite/ifcx": patch
---

Skip unchanged occurrence-spelled `bsi::ifc::class` updates on IFCX type nodes (e.g. `hello-wall.ifcx` `IfcWindow` typed as `IfcWindowType`) when no local type override exists, and guard `@ifc-lite/ifcx` class-code reads against non-string `bsi::ifc::class.code` values so malformed room snapshots never crash reconstruction with `toUpperCase is not a function`.
