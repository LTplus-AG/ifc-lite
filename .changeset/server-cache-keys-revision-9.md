---
"@ifc-lite/server-bin": patch
---

The server parses files again that it cached before the geometry corrections in this release. Its cache keys move to `-json-v12`, `-parquet-v14` (default layout), `-parquet-v15` (shared shapes), `-parquet-optimized-v6`, `-datamodel-v13` and `-symbolic-v8`, with the matching metadata and progress entries. Entries under older keys are no longer used.
