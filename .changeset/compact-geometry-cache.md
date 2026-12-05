---
"@ifc-lite/cache": minor
"@ifc-lite/geometry": minor
"@ifc-lite/renderer": major
"@ifc-lite/viewer": patch
---

Compact-geometry loads now write the warm-reopen cache, and the scene snapshot too when the stream itself put meshes into buckets and the compact pages have settled by the finalize. A reopen draws the meshes the cold load kept on compact pages from compact pages again, without decoding them to f32; meshes the cold load moved into buckets come back in the snapshot's bucket batches, as before.

- `@ifc-lite/cache` format v29: a geometry chunk that holds a compact mesh carries the new `GeometryChunkFlags.CompactRows` and stores each compact mesh as its GPU records (12-byte quantized vertices and u16 indices), read back as a compact mesh. Every other chunk is laid out as in v28. The viewer's cache key carries the format version, so it never opens an older entry and caches a fresh v29 one; this release does not make `BinaryCacheReader` refuse older formats.
- `@ifc-lite/renderer`: a finished-scene snapshot can now be captured from a scene that draws compact pages, when its stream put pieces into buckets and nothing is still queued for or leaving the pages at the finalize. It holds the bucket batches only. A hydrating reopen queues its compact meshes for pages again, keeping the verdicts the cold load reached.
- `@ifc-lite/renderer` (breaking): `SceneSnapshot` has a new required `paged` field and `SceneSnapshotBatch` a new required `pieceIndexCounts` field, and the snapshot format moves to revision 4. Hydration now matches the reopen's meshes to the snapshot by structure, not just by count: compact meshes by their sorted `[expressId, vertexCount, indexCount]`, and bucket pieces by entity at each position plus each piece's index count. It refuses on any mismatch. Contents are not compared, so a caller must hydrate a snapshot only with the meshes it was captured from. The viewer does: it attaches a snapshot only to the cache write it was captured with (compare-and-set on that write's `createdAt` and `fullSourceHash`), and a reopen decodes its meshes from that same record. Older snapshots are refused, and a reopen of one falls back to the mesh cache.
  Migration: code that builds a `SceneSnapshot` itself adds `paged` (sorted `[expressId, vertexCount, indexCount]` triples of the compact meshes left on pages; `new Uint32Array(0)` when there are none) and, per batch, `pieceIndexCounts` (each piece's index count, parallel to `expressIds`). Snapshots captured by `Scene` already carry both.
- `@ifc-lite/viewer`: a compact load is cacheable and keyed apart (`-cg`), so a load with compact geometry off never reads its entry.
- `@ifc-lite/viewer`: after a scene-snapshot reopen, Home frames the box the original load framed (type-hidden elements left out) instead of the full scene box, so it matches a fresh load.
- `@ifc-lite/geometry/compact`: `compactDecodedArrays(mesh)` reports the f32 arrays a compact shell has decoded and keeps, without decoding it, so a memory budget can count them.
