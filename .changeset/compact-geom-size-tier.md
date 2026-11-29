---
"@ifc-lite/viewer": patch
---

Compact geometry (`compactGeom`, off by default) only applies to sources of at least 10 MiB, the tier at which the global instance plan and out-of-core already start. A smaller file loads on the exact f32 path, exactly as with the flag off: it takes the small-file fast path and the mesh cache, fetches no compact code, and reports `compactGeom` off as its telemetry arm.
