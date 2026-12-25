---
"@ifc-lite/server-bin": patch
---

The server parses files again that it cached before the geometry corrections in this release. Its cache keys move to `-json-v13`, `-parquet-v16` (default layout), `-parquet-v17` (shared shapes), `-parquet-optimized-v7`, `-datamodel-v14` and `-symbolic-v9`, with the matching metadata and progress entries. Entries under older keys are no longer used.
