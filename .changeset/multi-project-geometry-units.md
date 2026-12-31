---
"@ifc-lite/geometry": patch
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

Resolve per-project length and plane-angle units in multi-project IFC files across WASM pre-pass, batch caches, and overlay extraction, and split `@ifc-lite/geometry` job batches by owning `IfcProject` unit class when the pre-pass reports mixed project units (`projectUnits`). Single-project files take the existing unsplit fast path.
