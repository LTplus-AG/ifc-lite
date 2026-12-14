---
"@ifc-lite/renderer": patch
"@ifc-lite/wasm": patch
---

Keep opt-in GPU extrusions on the CPU when placement precision or polygon topology makes tessellation unsafe. Reject collapsed GPU cap triangles before adopting the mesh.
