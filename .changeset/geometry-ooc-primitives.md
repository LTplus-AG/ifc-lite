---
"@ifc-lite/geometry": minor
---

Add out-of-core geometry primitives (pure-JS LZ4 block codec `lz4-block`, random-access block-compressed `ByteSource` `blocked-source`, 1 MiB-aligned streaming file-shard scanner `shard-file-scan`, SAB radix-sorted index stitching `shard-stitch-index`, packed multi-record `installSparseIds` and monotonic skip-sort in `out-of-core`, bounded-arena OOC worker sizing in `worker-count`, and size-aware `readOutOfCoreFlagForSize`) and automatically arm out-of-core sparse ingest in `sparsePoolFor` for `>= 200 MiB` loads when `outOfCore` is unset (disable via `?perf.ooc=0`, `__IFC_LITE_OOC = 0`, or `outOfCore: false`).
