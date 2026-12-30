---
"@ifc-lite/wasm": patch
---

Faceted BREP shells are triangulated into one buffer per shell instead of one per face, with less temporary allocation. The mesh that comes out is the same.
