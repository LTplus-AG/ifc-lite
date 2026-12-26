---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

A large slab turned in plan can hold more openings made of overlapping boxes. From about 60 such openings on, the slab ran out of its work limit, and the remaining openings were cut as larger, straight boxes. A cut that does reach a work limit is now reported as such, no longer as a matter of polygon counts (#15111).
