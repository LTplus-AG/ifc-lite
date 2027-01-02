---
"@ifc-lite/renderer": patch
---

`Renderer.loadGeometry` and `Renderer.addMeshes` now log one `console.warn` per refused upload naming the size of the call, why it failed (including when the GPU device is lost during upload), and pointing to the returned `GpuUploadOutcome`, without changing the returned outcome.
