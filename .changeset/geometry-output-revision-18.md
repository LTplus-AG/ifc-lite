---
"@ifc-lite/viewer": patch
"@ifc-lite/server-bin": patch
---

The viewer rebuilds cached meshes, large-model tiles and 2D symbols when you reopen a model so it picks up the geometry fixes after 20.1.0. Clients that request models by hash must upload the original file once to rebuild the server cache.

The new server keys end in `-json-v22`, `-parquet-v32` (flat), `-parquet-v33` (shared shapes), `-parquet-metadata-v19`, `-parquet-progress-v13`, `-parquet-optimized-v15`, `-parquet-optimized-metadata-v17`, `-datamodel-v26`, `-datamodel-rooted-v26` and `-symbolic-v17`.
