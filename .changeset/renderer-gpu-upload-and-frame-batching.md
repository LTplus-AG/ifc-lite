---
"@ifc-lite/renderer": patch
---

Batch per-page compact-geometry streaming uploads and buffer growths into single queue writes and one copy submission per append, batch shadow-pass instanced RTE compute dispatches and render-pass state bindings, and remove per-draw uniform and normal-packing allocations. Rendered pixels, picking, and shadow outputs remain unchanged.
