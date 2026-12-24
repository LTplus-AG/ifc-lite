---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

Solids with inner cavities (`IfcFacetedBrepWithVoids`, `IfcAdvancedBrepWithVoids`) are now hollow. The cavities were left out, so volume and weight were too large: a 2 m cube with a 1 m cavity had 8 m³ and now has 7 m³. This also holds when such a solid is the first operand of a boolean.
