---
"@ifc-lite/wasm": patch
"@ifc-lite/geometry": patch
"@ifc-lite/viewer": patch
---

Behind `perf.globalInstancing`: the first frame no longer waits for the global instance plan. The streaming pre-pass used to hash the content key of every job before it dispatched the first one. It now plans in doubling stages: the first 1024 jobs are hashed, planned from their own keys and dispatched at once, and each later stage is hashed while the workers mesh the one before. A key is planned from the stage at which its count reaches the gate, and it keeps its index. Members in earlier stages stay flat (fewer than eight per key). The plan still depends only on the file. `global-key-plan` now closes the plan after the last `jobs` event instead of preceding the first; `planIndex` on each `jobs` event is unchanged (`docs/api/wasm.md`). A held pool (a source of at least 512 MiB meshed by one worker, #10264) still delivers its first jobs only after the whole pre-pass, so its first frame still waits for the full plan. An exact load under the plan whose first arrivals are instanced only now publishes a first frame and frames the camera while it streams, as the retained kernel does; flat geometry that follows keeps that camera (and any move the user made), and the completion refit frames both. Before, an all-instanced scene showed nothing framed until its stream ended.
