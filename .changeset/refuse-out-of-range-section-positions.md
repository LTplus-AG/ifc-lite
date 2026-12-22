---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

An `IfcSectionedSolidHorizontal` whose cross-section station or offset does not fit the f32 of a mesh (`1.E39`) is now refused and counted in the refused-element diagnostics, for both `IfcDistanceExpression` and `IfcPointByDistanceExpression`. Before, it was swept to infinite positions.
