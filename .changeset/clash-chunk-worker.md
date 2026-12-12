---
"@ifc-lite/wasm": minor
---

Add `ClashChunkWorker` WASM API (`f64` paged broad-phase cursor and bounded chunk narrow-phase runner with Belady + soft-budget LRU BVH eviction) and back `ClashSession` with zero-clone `f32` arenas and soft-budget LRU BVH eviction (preserving `ClashSession::ingest`'s existing `f32` AABB signature).
