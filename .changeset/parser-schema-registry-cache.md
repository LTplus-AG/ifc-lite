---
'@ifc-lite/parser': patch
---

Avoid re-enumerating bundled schema registry keys on repeated metadata and entity-name lookups, and cache per-schema name snapshots across overlay revisions while the registry's entity key set is unchanged (#15344).
