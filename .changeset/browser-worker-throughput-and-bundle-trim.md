---
"@ifc-lite/geometry": patch
"@ifc-lite/viewer": patch
---

Improve browser parallel geometry throughput and cold-load startup bundle size:

- Enable demand-driven work-stealing slice dispatch on multi-worker whole-file geometry loads so fast workers dynamically steal unique-job slices around CSG stragglers while keeping repeated affinity keys sticky per worker.
- Transfer owned typed-array buffers zero-copy across pre-pass streaming events, sharded style finalization replies, style finalize support spans, and global instance-plan column broadcasts.
- Keep guided tour definitions, controller, demo-kit loaders, IFCX demo stack, and section alignment controller off the viewer eager startup bundle until activated.
