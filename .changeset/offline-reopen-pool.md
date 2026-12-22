---
"@ifc-lite/renderer": patch
---

`Scene.addInstancedShard` takes an optional count of the instanced occurrences known to follow, so a stored scene engages the GPU instance pool before its first shard uploads instead of uploading every template twice. Preparing a shard's occurrences no longer allocates per occurrence; the prepared bytes are unchanged. Uploading a model that was never moved no longer copies its occurrence records and anchors, and grouping identical templates no longer hashes every byte of each.
