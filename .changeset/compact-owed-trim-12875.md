---
"@ifc-lite/renderer": patch
---

A compact scene now settles when its owed page trim loses its queued meshes, either to a removal or to a bucket upload that threw. `hasQueuedMeshes()` reports the owed trim so the viewer's drain loop pays it, the way an upload would have: it waits for the pipeline probe while pages exist, and an owed judgment of f32 writes still runs on pages already trimmed. Before, the obligation stayed set and finished-scene snapshots were refused until the scene was reset or new compact work arrived.
