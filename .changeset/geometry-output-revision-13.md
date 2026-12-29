---
"@ifc-lite/viewer": patch
"@ifc-lite/server-bin": patch
---

Rebuild cached meshes, large-model tiles and 2D symbols when a model reopens so earlier results cannot hide geometry corrections such as sloped openings (#15828). The server also refreshes cached responses, metadata and progress. Clients using hash-only requests must upload the original file once to populate the new cache.
