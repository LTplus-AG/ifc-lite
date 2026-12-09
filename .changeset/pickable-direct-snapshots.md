---
"@ifc-lite/renderer": patch
---

Use `Renderer.prepareDirectSnapshotPicking(withInstanced)` to initialize the lazy picker before a GPU-only snapshot commit. Refuse the commit when the adopted batches are incomplete or the GPU picker cannot draw them. Discard pick requests if the viewport or camera changes while the GPU pick pipelines initialize. Treat a snapshot with a missing JSON table as a cache miss.
