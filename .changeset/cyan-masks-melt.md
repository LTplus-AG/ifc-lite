---
'@ifc-lite/renderer': patch
'@ifc-lite/geometry': minor
'@ifc-lite/wasm': minor
---

Support per-solid GPU tessellation flag readback during compute and GPU-side removal of rejected entities' index ranges before scene adoption.

Accept an IFGP class mask at load time. Products with a solid outside the mask stay in the CPU meshing pipeline.
