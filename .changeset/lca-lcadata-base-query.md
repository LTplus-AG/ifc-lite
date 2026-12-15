---
'@ifc-lite/lca': minor
'@ifc-lite/cli': patch
---

`lcadataSource` puts the dataset path before a base URL's query or fragment, so a proxy base such as `https://proxy.example/kbob?key=K` requests `/kbob/api/kbob/datasets/<edition>?key=K` instead of burying the path in the query. A proxy that took the whole upstream URL in its query must now be set up to take the path. For `current`, the served `version` must be a full KBOB edition key (such as `2009-1-2022-v9.0`), and `matchesEdition('current', version)` is now false for anything else, so callers never print whatever a server put there. `ifc-lite lca` no longer names a cached dataset's version unless it is such a key.
