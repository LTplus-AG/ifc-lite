---
'@ifc-lite/geometry': patch
'@ifc-lite/wasm': patch
---

The main-thread WASM streaming path now copies the source file into WASM once for all of its geometry batches, not once per batch. It installs the file with `setSourceBytes` before the pre-pass and meshes each batch with `processGeometryBatchFromSource`. The pre-pass still takes its own copy, as before.

`IfcAPI.contentGeneration()` is new. It changes whenever installed content is replaced or cleared, and never during a batch. The stream checks it before each batch. If anything replaced or cleared the content in between, such as another load on the same `IfcAPI` or a direct `clearPrePassCache()`, the stream copies per batch for the rest of the load, exactly as before.

The held copy is released with the pre-pass cache right before `complete`, so a consumer that stops reading there does not keep it. It is also released on a throw, an empty model or abandonment. WASM builds without these calls keep the per-batch copy.
