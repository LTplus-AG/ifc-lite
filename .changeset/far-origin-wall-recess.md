---
"@ifc-lite/server-bin": patch
"@ifc-lite/wasm": patch
---

Keep finish-layer recesses in turned walls 200 m or more from the origin from cutting through the wall core. World-scale single-precision rounding is now projected onto the opening penetration axis so flush recess mouths stay open without extending through the wall, while interior through-openings and perpendicular shifts preserve full cuts.
