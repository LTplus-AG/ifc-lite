---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

On large slabs rotated in plan, openings made of overlapping boxes could turn into oversized straight cuts after about 60 openings. The geometry engine now handles more of these openings within its work allowance. If checking shared corners and faces exhausts that allowance, the load report identifies the affected element and says whether a single cut or the whole element reached its limit (#15111).
