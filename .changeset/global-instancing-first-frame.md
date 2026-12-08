---
"@ifc-lite/wasm": patch
"@ifc-lite/geometry": patch
"@ifc-lite/viewer": patch
---

Behind `perf.globalInstancing`: the first frame no longer waits for the global instance plan. The streaming pre-pass used to hash the content key of every job before it dispatched the first one. It now plans in doubling stages: the first 1024 jobs are hashed, planned from their own keys and dispatched at once, and each later stage is hashed while the workers mesh the one before. A key is planned from the stage at which its count reaches the gate, and it keeps its index. Members in earlier stages stay flat (fewer than eight per key). The plan still depends only on the file. An exact load under the plan whose first arrivals are instanced only now publishes a first frame and frames the camera while it streams, as the retained kernel does; flat geometry that follows keeps that camera (and any move the user made), and the completion refit frames both. Before, an all-instanced scene showed nothing framed until its stream ended.
