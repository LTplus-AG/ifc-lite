---
"@ifc-lite/ifcx": minor
"@ifc-lite/cli": patch
"@ifc-lite/collab-server": patch
"@ifc-lite/viewer": patch
---

IFCX layer files keep every digit of large integers beyond 2^53 (#15106). Adds `parseIfcxLayerJson` to `@ifc-lite/ifcx` and updates layer hashing (`canonicalizeLayer` / `computeLayerId`), the CLI layer commands (`layer publish`, `load`, `push`, `bake`), the collab-server layer registry (HTTP and disk store), and the viewer's layer registry client and store to agree on exact JSON integer literals while preserving `blake3` layer ID compatibility with existing stored numeric typed records.
