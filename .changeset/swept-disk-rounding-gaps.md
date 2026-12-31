---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

Close sub-millimetre rounding gaps on mitred `IfcSweptDiskSolid` directrices so composite curves and polylines whose consecutive pieces miss by rounding stay watertight without collapsing their cross-section.
