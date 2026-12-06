---
"@ifc-lite/renderer": minor
---

Add opt-in `gpuTessellation` flag (default `false`) on `Renderer`, GPU batch registration (`addGpuTessellatedBatch` / `hasGpuTessellatedBatches`) on `Scene` / `SceneContents` with `PickingManager` `'lanes'` routing, and the `@ifc-lite/renderer/gpu-tessellation` subpath exporting the dominant-load GPU mesh-placement compute pass, fast analytic parametric extrusion dispatch (`GpuTessellator.dispatchParametricExtrusions`), opt-in mesh-equivalence oracle with CPU fallback classifier, and zero-readback `Scene` adapter.
