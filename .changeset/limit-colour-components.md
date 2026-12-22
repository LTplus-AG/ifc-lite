---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

A colour component outside the 0..1 that IFC allows is now drawn at the nearer end, for `IfcColourRgb` and `IfcColourRgbList`. Before, a value such as `7.` went into the mesh colour and every export unchanged. An `IfcColourRgb` component of a surface style beyond the f32 range (`1.E40`) is refused and counted, and the element takes its default colour, as for `1.E400`.
