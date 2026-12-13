---
"@ifc-lite/renderer": minor
"@ifc-lite/geometry": minor
---

Add lazy IFGP v1 binary decoding, on-demand GPU batch CPU readback (`readbackGpuBatchesAsMeshData`), `Scene.removeGpuTessellatedModel`/`getGpuTessellatedBatches`/`getGpuTessellatedEntityIds`, worker/main-thread `gpuParametric` forwarding in `@ifc-lite/geometry`, and end-to-end viewer streaming/picking/recovery/export integration behind `PERF_FLAGS['gpuTessellation']`.
