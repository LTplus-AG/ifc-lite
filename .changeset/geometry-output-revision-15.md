---
"@ifc-lite/viewer": patch
"@ifc-lite/server-bin": patch
---

Rebuild cached meshes, large-model tiles and 2D symbols when a model reopens so earlier results cannot hide the post-revision-14 geometry corrections (including #16026). The server raises all cache keys to `-json-v19`, `-parquet-v26` (flat), `-parquet-v27` (`shared-shapes`), `-parquet-metadata-v16`, `-parquet-progress-v10`, `-parquet-optimized-v12`, `-parquet-optimized-metadata-v14`, `-datamodel-v23`, `-datamodel-rooted-v23` and `-symbolic-v14`. Clients using hash-only requests must upload the original file once to populate the new cache.
