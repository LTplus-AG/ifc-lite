---
'@ifc-lite/geometry': patch
'@ifc-lite/wasm': patch
---

The main-thread WASM streaming path now copies the source file into WASM once for the pre-pass and all of its geometry batches, not once per call. It installs the file with `setSourceBytes`, runs the pre-pass over it with the new `IfcAPI.buildPrePassOnceFromSource()`, and meshes each batch with `processGeometryBatchFromSource`. The pre-pass reads the held file, so one stream never puts two copies of it in WASM. A held file stays in WASM between batches, where the old path had none, so a stream holds it only when no other stream does and the WASM heap has ample room left. A new stream first hands back the file of any suspended stream, and then both copy per call. A stream that finds the heap short, or a file already installed on the `IfcAPI`, copies per call from the start, as before.

`IfcAPI.contentGeneration()` is new. It changes whenever installed content is replaced or cleared, and never during a batch. `IfcAPI.sourceToken()` and `IfcAPI.hasSourceBytes()` are new too: the token identifies the held file and changes whenever that file is replaced, released or cleared. The stream checks both before each batch. If anything changed either in between, such as another load on the same `IfcAPI`, a direct pre-pass or a direct `clearPrePassCache()`, the stream copies per batch for the rest of the load, exactly as before.

`IfcAPI.releaseSourceBytes(token)` is new. It drops the held file only while `token` still identifies it, and leaves the index, finishes, diagnostics and `contentGeneration()` alone. The stream calls it as soon as it stops reading its file: when it falls back to the per-batch copy, or right before `complete`, so a consumer that stops reading there does not keep the file. The pre-pass cache is still cleared from `finally`, at the same points as before: on completion, a throw or an iterator close. An iterator left suspended mid-stream without `return()` keeps the held file until it is resumed or closed, the next stream starts, another load replaces it, or `clearPrePassCache()` runs.

WASM builds without these calls keep the per-batch copy.
