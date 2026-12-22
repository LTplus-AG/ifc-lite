---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

A single `IfcCartesianPoint` beyond the f32 range (`1.E39`) no longer decides the model offset. When the offset came from the scan of all points, such a point pulled the centre so far away that every ordinary vertex left the f32 range too. The point is now skipped, as one beyond the f64 range already was.
