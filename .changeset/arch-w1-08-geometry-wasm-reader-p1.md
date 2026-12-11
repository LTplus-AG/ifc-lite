---
"@ifc-lite/geometry": patch
---

Extract shared single-read WASM mesh/texture reader (`wasm-mesh-reader`) with atomic batch staging, fix duplicate WASM texture getter reads and `repeatS`/`repeatT` preservation in `worker-mesh-texture`, and tighten typing in `geometry-coordinate`, `geometry.worker`, `node-wasm-bytes`, `worker-trace`, and `ifc-lite-bridge` with no public API change.
