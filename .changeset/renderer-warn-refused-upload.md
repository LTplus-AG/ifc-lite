---
"@ifc-lite/renderer": patch
---

`Renderer.loadGeometry` and `Renderer.addMeshes` now log one `console.warn` per refused upload stating how many shapes were not drawn, why, and pointing to the returned `GpuUploadOutcome`.
