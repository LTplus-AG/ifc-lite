---
'@ifc-lite/codegen': patch
'@ifc-lite/parser': minor
---

Reuse schema name indexes across property edits while keeping bundled registries mutable and directly cloneable with `structuredClone` and `postMessage`. Lookups continue to respect the first matching name in registry order (#15344).
