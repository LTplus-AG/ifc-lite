---
"@ifc-lite/wasm": minor
"@ifc-lite/renderer": minor
---

Allow opt-in WebGPU tessellation for eligible IFC products with a single material colour or an authored surface finish. GPU batches preserve the selected item's colour, metallic and roughness. Products with several solid records, and extrusions whose CPU mesh would open at a nearly collinear profile vertex, stay on the CPU.
