---
"@ifc-lite/wasm": minor
---

Add `UnboundedStreamScanner`, a stateful 64-bit streaming STEP scanner for multi-gigabyte IFC files that carries full lexical state across fixed chunks, builds monotonic 64-bit entity block runs, extracts GUID/property/type/void/style/material relationship edges, resolves chunk-local placements and `IfcRepresentationMap` hints, and emits a bounded `IfcProject` -> `IfcSite` -> `IfcBuilding` -> `IfcBuildingStorey` spatial hierarchy summary.
