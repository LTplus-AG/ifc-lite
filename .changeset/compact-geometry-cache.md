---
"@ifc-lite/cache": minor
"@ifc-lite/geometry": minor
"@ifc-lite/renderer": patch
"@ifc-lite/viewer": patch
---

Compact-geometry loads now write the warm-reopen cache and scene snapshot. A reopen draws the meshes the cold load kept on compact pages from compact pages again, without decoding them to f32; meshes the cold load moved into buckets come back in the snapshot's bucket batches, as before.

- `@ifc-lite/cache` format v29: a geometry chunk that holds a compact mesh carries the new `GeometryChunkFlags.CompactRows` and stores each compact mesh as its GPU records (12-byte quantized vertices and u16 indices), read back as a compact mesh. Every other chunk is laid out as in v28. Entries of an older format are rejected and rebuilt, as on every version bump.
- `@ifc-lite/renderer`: a finished-scene snapshot can now be captured from a scene that draws compact pages. It holds the bucket batches only. A hydrating reopen queues its compact meshes for pages again, keeping the verdicts the cold load reached.
- `@ifc-lite/viewer`: a compact load is cacheable and keyed apart (`-cg`), so a load with compact geometry off never reads its entry.
- `@ifc-lite/viewer`: after a scene-snapshot reopen, Home frames the box the original load framed (type-hidden elements left out) instead of the full scene box, so it matches a fresh load.
- `@ifc-lite/geometry/compact`: `compactDecodedArrays(mesh)` reports the f32 arrays a compact shell has decoded and keeps, without decoding it, so a memory budget can count them.
