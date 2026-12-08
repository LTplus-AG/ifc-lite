---
"@ifc-lite/geometry": minor
---

Add out-of-core geometry primitives (pure-JS LZ4 block codec `lz4-block`, random-access block-compressed `ByteSource` `blocked-source`, 1 MiB-aligned streaming file-shard scanner `shard-file-scan`, SAB radix-sorted index stitching `shard-stitch-index`, packed multi-record `installSparseIds` and monotonic skip-sort in `out-of-core`, bounded-arena OOC worker sizing in `worker-count`, and a 96 MiB default arena for out-of-core loads of 512 MiB or more). Out-of-core ingest stays off unless `outOfCore`, `?perf.ooc=1` or `__IFC_LITE_OOC = 1` arms it.
