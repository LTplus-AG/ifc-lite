---
"@ifc-lite/viewer": patch
"@ifc-lite/server-bin": patch
---

Rebuild cached meshes, large-model tiles and 2D symbols when a model reopens so earlier results cannot hide the post-revision-15 geometry corrections. The server raises all cache keys to `-json-v20`, `-parquet-v28` (flat), `-parquet-v29` (`shared-shapes`), `-parquet-metadata-v17`, `-parquet-progress-v11`, `-parquet-optimized-v13`, `-parquet-optimized-metadata-v15`, `-datamodel-v24`, `-datamodel-rooted-v24` and `-symbolic-v15`. Clients using hash-only requests must upload the original file once to populate the new cache.
