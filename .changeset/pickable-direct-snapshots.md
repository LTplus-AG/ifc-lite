---
"@ifc-lite/renderer": patch
---

Refuse GPU-only scene snapshots when their adopted batches are incomplete or the GPU picker cannot draw them. Discard pick requests if the viewport or camera changes while the GPU pick pipelines initialize. Treat a snapshot with a missing JSON table as a cache miss.
