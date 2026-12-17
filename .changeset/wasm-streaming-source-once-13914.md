---
'@ifc-lite/geometry': patch
'@ifc-lite/wasm': patch
---

The main-thread WASM streaming path now copies the source file into WASM once for all of its geometry batches, not once per batch. It installs the file with `setSourceBytes` before the pre-pass and meshes each batch with `processGeometryBatchFromSource`. The pre-pass still takes its own copy, as before.

`IfcAPI.contentGeneration()` is new. It changes whenever installed content is replaced or cleared, and never during a batch. The stream checks it before each batch. If anything replaced or cleared the content in between, such as another load on the same `IfcAPI` or a direct `clearPrePassCache()`, the stream copies per batch for the rest of the load, exactly as before.

The held copy is released with the pre-pass cache right before `complete`, so a consumer that stops reading there does not keep it. It is also released when the stream throws or its iterator is closed, for example a `for await` loop that breaks early. An iterator left suspended before `complete` without `return()` keeps the held copy until it is resumed or closed, another load replaces it, or `clearPrePassCache()` runs.

A stream clears only content it still owns: once `contentGeneration()` shows that another load, another stream or a direct `getApi()` caller replaced or cleared it, the stream leaves whatever is installed now alone. WASM builds without these calls keep the per-batch copy and clear as before.
