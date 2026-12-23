---
"@ifc-lite/parser": patch
"@ifc-lite/server-bin": patch
"@ifc-lite/wasm": patch
---

A length unit defined through another conversion-based unit, such as a chain of 66 `FOOT`, now takes the size of that unit. Both readers used to treat the inner unit as metres, so the model came out 3.28 times too large. When the inner unit's own conversion factor is zero, negative, missing or too large to represent, the length unit is now reported as unusable instead of being read as metres: the 3D view refuses the geometry and says why, and `@ifc-lite/parser` reports the unit as unknown.

In `@ifc-lite/parser`, project units also follow an inner derived or conversion-based unit, as the native reader does, also when the model has edits, and a length unit whose conversion factor cannot be read is reported as unknown instead of taking the scale of its component.
