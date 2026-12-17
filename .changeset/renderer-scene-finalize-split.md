---
"@ifc-lite/renderer": patch
---

Internal refactor: the scene's streaming finalize (re-grouping streamed meshes and rebuilding their batches, synchronously or time-sliced, with rollback on failure) moves into its own module. Rendering and the public API are unchanged.
