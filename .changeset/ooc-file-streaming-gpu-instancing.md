---
"@ifc-lite/geometry": patch
"@ifc-lite/renderer": patch
---

Optimize File-backed out-of-core sparse streaming with 16 KiB LZ4 blocks, bounded single-pass mapped-item affinity routing, uniform per-worker backpressure, and deferred blocked-source handoff; add automatic per-template recovery when `GpuInstancePool` compute-pipeline validation fails.
