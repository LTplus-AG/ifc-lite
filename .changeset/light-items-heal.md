---
"@ifc-lite/renderer": patch
---

Reduce WebGPU upload traffic for repeated vertex data in flat geometry and instanced templates. The renderer decodes packed staging buffers on the GPU before expanding vertices into the existing draw layout.
