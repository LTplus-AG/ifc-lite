---
'@ifc-lite/geometry': patch
---

The main-thread WASM streaming path now copies the source file into WASM once per load instead of once per batch. It installs the file with `setSourceBytes` after the pre-pass and meshes every batch with `processGeometryBatchFromSource`. The held copy is dropped with the pre-pass cache when the stream completes, finds no geometry, throws, or is abandoned. WASM builds without the setter keep the per-call copy.
