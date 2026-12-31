---
"@ifc-lite/viewer": patch
"@ifc-lite/server-bin": patch
---

Rebuild cached meshes, large-model tiles and 2D symbols when a model reopens so earlier results cannot hide geometry and per-project unit corrections (including #15961, #15839, #15963, #15985, #16032, #15967, #15969 and #15918). The server raises all cache keys to `-json-v18`, `-parquet-v24` (flat), `-parquet-v25` (`shared-shapes`), `-parquet-metadata-v15`, `-parquet-progress-v9`, `-parquet-optimized-v11`, `-parquet-optimized-metadata-v13`, `-datamodel-v22`, `-datamodel-rooted-v22` and `-symbolic-v13`. Clients using hash-only requests must upload the original file once to populate the new cache.
