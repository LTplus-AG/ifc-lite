---
"@ifc-lite/wasm": minor
---

Rust crates: `ProcessingRequest::cancel` now also stops the entity scan, the post-scan phases, the finish join and meshing jobs already queued, and a product already meshing stops at its resource checkpoints. `ifc-lite-geometry` adds a hidden `resource::with_cancellation` that installs a request token on the current thread. The server cancels a full parse when its handler is dropped by the request timeout or a disconnect, so the admission slot frees once native geometry work stops. The parquet routes still finish their data-model extraction first. A chunk cancelled while meshing is dropped, not emitted, and its instanced occurrences with it. The `@ifc-lite/wasm` minor carries the crates' minor release; its JavaScript API does not change.
