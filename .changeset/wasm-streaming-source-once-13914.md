---
'@ifc-lite/geometry': patch
'@ifc-lite/wasm': patch
---

The main-thread WASM streaming path now copies the source file into WASM once for all of its geometry batches, not once per batch. It installs the file with `setSourceBytes` before the pre-pass and meshes each batch with `processGeometryBatchFromSource`. The pre-pass still takes its own copy, as before. A stream that finds a file already installed on the `IfcAPI` leaves it alone and copies per batch, as before. So does a file above 512 MiB: the pre-pass still takes its own whole-file copy while the held one exists, and two copies of a larger file could exceed wasm32's 4 GiB heap.

`IfcAPI.contentGeneration()` is new. It changes whenever installed content is replaced or cleared, and never during a batch. `IfcAPI.sourceToken()` and `IfcAPI.hasSourceBytes()` are new too: the token identifies the held file and changes whenever that file is replaced, released or cleared. The stream checks both before each batch. If anything changed either in between, such as another load on the same `IfcAPI`, a direct pre-pass or a direct `clearPrePassCache()`, the stream copies per batch for the rest of the load, exactly as before.

`IfcAPI.releaseSourceBytes(token)` is new. It drops the held file only while `token` still identifies it, and leaves the index, finishes, diagnostics and `contentGeneration()` alone. The stream calls it as soon as it stops reading its file: when it falls back to the per-batch copy, or right before `complete`, so a consumer that stops reading there does not keep the file. The pre-pass cache is still cleared from `finally`, at the same points as before: on completion, a throw or an iterator close. An iterator left suspended mid-stream without `return()` keeps the held file until it is resumed or closed, another load replaces it, or `clearPrePassCache()` runs.

WASM builds without these calls keep the per-batch copy.
