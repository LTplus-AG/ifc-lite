---
"@ifc-lite/drawing-2d": patch
---

Split the GPU section cutter's WGSL shader and its CPU-side buffer packing into internal modules. `GPUSectionCutter` and `isGPUComputeAvailable` are unchanged, and the shader text and buffer layouts are byte-identical.
