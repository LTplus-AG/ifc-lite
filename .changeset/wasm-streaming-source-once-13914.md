---
'@ifc-lite/geometry': patch
'@ifc-lite/wasm': patch
---

The main-thread WASM streaming path now copies the source file into WASM once for all of its geometry batches, not once per batch. It installs the file with `setSourceBytes` before the pre-pass and meshes each batch with `processGeometryBatchFromSource`. The pre-pass still takes its own copy, as before.

`IfcAPI.contentGeneration()` is new. It changes whenever installed content is replaced or cleared, and never during a batch. The stream checks it before each batch. If anything replaced or cleared the content in between, such as another load on the same `IfcAPI` or a direct `clearPrePassCache()`, the stream copies per batch for the rest of the load, exactly as before.

`IfcAPI.releaseSourceBytes()` is new. It drops only the file `setSourceBytes` holds and leaves the index, finishes, diagnostics and `contentGeneration()` alone. The stream calls it right before `complete`, while the generation still shows its own install, so a consumer that stops reading there does not keep the file. The pre-pass cache is still cleared from `finally`, at the same points as before: on completion, a throw or an iterator close. An iterator left suspended before `complete` without `return()` keeps the held file until it is resumed or closed, another load replaces it, or `clearPrePassCache()` runs.

WASM builds without these calls keep the per-batch copy.
