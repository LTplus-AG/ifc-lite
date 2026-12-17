---
'@ifc-lite/geometry': patch
---

The main-thread WASM streaming path now copies the source file into WASM once for all of its geometry batches, not once per batch. It installs the file with `setSourceBytes` before the pre-pass and meshes every batch with `processGeometryBatchFromSource`.

The pre-pass still takes its own copy, as before. The held copy is dropped with the pre-pass cache when the stream completes, finds no geometry, throws, or is abandoned. If another load on the same `GeometryProcessor` clears it between two batches, the stream installs it again. WASM builds without the setter keep the per-batch copy.
