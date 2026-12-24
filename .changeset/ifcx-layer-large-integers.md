---
"@ifc-lite/ifcx": patch
"@ifc-lite/cli": patch
"@ifc-lite/collab-server": patch
"@ifc-lite/viewer": patch
---

IFCX layer files keep every digit of large integers beyond 2^53 (#15106). Layer hashing (`canonicalizeLayer` / `computeLayerId`), the CLI layer commands (`layer publish`, `load`, `push`, `bake`), the collab-server layer registry (HTTP and disk store), and the viewer's layer registry client and store now agree on the exact JSON integer literal instead of rounding through `JSON.parse` / `JSON.stringify`.
