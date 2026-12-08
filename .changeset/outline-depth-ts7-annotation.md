---
"@ifc-lite/drawing-2d": patch
---

Destructure `SpatialGrid` fields before cell lookup in `OutlineDepthIndex.collectEnvelope` to avoid a TypeScript 7 TS7022 circular-inference error on `bucket`.
