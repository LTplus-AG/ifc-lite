---
"@ifc-lite/viewer": patch
---

Compact GPU records are no longer optional: every primary load whose source is past the small-file tier (10 MiB of the bytes the geometry pool meshes) asks its workers for compact records, with no flag. The `compactGeom` perf flag is gone, with its `perf-compact-geom` PostHog binding, the `?compactGeom` URL param and the `compactGeom` telemetry arm. `ifc_model_loaded` now carries `compact_records` (true or false) for the WASM load path, so a large load that fell back to f32 meshes stays visible in telemetry. The ramp was at 100%, so sessions that got its value already loaded this way. Sessions that got no value from PostHog (analytics opted out, flags not yet loaded when the load started, or a build without a PostHog key) loaded f32 meshes and now get compact records too; their warm-reopen cache entries move to the compact key (`-cg`, cache v29), so their first reopen of a file cached before parses once. There is no runtime switch back: `?compactGeom=0` is ignored, and a rollback is a revert.

Unchanged: a small-file-tier source, a federated model and a load whose compact code fails to fetch (or stalls past 10 s) still load exact f32 meshes, and the renderer still moves the meshes it refuses or demotes off their pages onto its f32 buckets.
