---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

Plan symbols no longer apply the representation context's WorldCoordinateSystem. The 3D bodies never did, so in a model whose context WCS is rotated or offset, floor-plan symbols were drawn turned or shifted away from the bodies they annotate. A dangling or missing context or WCS reference still marks the symbol as unresolved.
