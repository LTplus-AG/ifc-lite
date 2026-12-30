---
"@ifc-lite/geometry": patch
---

Split geometry job batches by owning `IfcProject` unit class when the pre-pass reports mixed project units (`projectUnits`), passing each class's length and plane-angle scales to `processGeometryBatch` across main-thread streaming, parallel workers, and subgraph re-meshing. Single-project files take the existing unsplit fast path.
