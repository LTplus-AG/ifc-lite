---
"@ifc-lite/wasm": patch
---

Alignment sampling, linear placements and sectioned solids now reject stations outside a bounded curve. Sections follow the same line or circle as linear placements, including when `DistanceAlong` uses `IfcParameterValue`. Unsupported parameter conversions and unavailable horizontal projections produce an error (#15022).
