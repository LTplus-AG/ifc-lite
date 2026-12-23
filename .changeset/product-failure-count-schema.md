---
"@ifc-lite/geometry": patch
"@ifc-lite/server-client": patch
"@ifc-lite/wasm": patch
---

`GeometryDiagnostics.schemaVersion` moves from 6 to 7 and the `getPipelineDiagnostics()` report from 2 to 3. `totalCsgFailures` and `failuresByReason` now count a failed boolean item once for every product that uses it, and `productsWithFailures` counts those products, so numbers from earlier versions can be lower for the same model. A product placed from an `IfcMappedItem` source or instanced template that another product meshed does not repeat the failures inside it, and a failed boolean inside an `IfcCsgSolid` raises the totals only. No field is added, renamed or removed (#4083, #14192, #14193).
