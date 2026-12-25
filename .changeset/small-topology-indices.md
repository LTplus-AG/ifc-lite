---
"@ifc-lite/renderer": patch
---

Reduce WebGPU uploads for meshes whose local indices fit in one byte. The renderer expands them to the same 32-bit draw indices in the existing compute pass.
