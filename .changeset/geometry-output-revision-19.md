---
"@ifc-lite/viewer": patch
"@ifc-lite/server-bin": patch
---

The viewer rebuilds cached meshes, large-model tiles and 2D symbols when you reopen a model so it picks up the next batch of geometry fixes after revision 18. Clients that request models by hash must upload the original file once to rebuild the server cache.

The new server keys end in `-json-v23`, `-parquet-v34` (flat), `-parquet-v35` (shared shapes), `-parquet-metadata-v20`, `-parquet-progress-v14`, `-parquet-optimized-v16`, `-parquet-optimized-metadata-v18`, `-datamodel-v27`, `-datamodel-rooted-v27` and `-symbolic-v18`.
