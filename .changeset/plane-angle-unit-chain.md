---
"@ifc-lite/server-bin": patch
"@ifc-lite/wasm": patch
---

An angle unit defined through another unit, such as a minute of 1/60 `DEGREE` or a degree of 17.45 milliradians, now takes the size of that unit when geometry is built. The inner unit used to be read as the radian, so arcs, revolutions and every other angle of such a file came out about 57 times too large for a unit over the degree. Files whose degree is defined over the plain radian, as almost all are, read as before.
