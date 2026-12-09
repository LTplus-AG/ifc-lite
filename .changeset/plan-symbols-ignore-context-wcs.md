---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

Plan symbols that accompany a selected 3D product body (on either the occurrence or its type representation maps) no longer apply the representation context's WorldCoordinateSystem, matching the 3D mesher so floor-plan symbols stay aligned with rotated or offset bodies. Standalone annotations without a selected product body continue to apply the resolved WCS, and a dangling, absent, or malformed context or WCS reference still marks the symbol unresolved.
