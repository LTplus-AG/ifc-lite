---
"@ifc-lite/server-bin": patch
---

The server parses files again that it cached before the geometry and 2D symbol corrections in this release. Its cache keys move to `-json-v14`, `-parquet-v18` (default layout), `-parquet-v19` (shared shapes), `-parquet-optimized-v8`, `-datamodel-v18` and `-symbolic-v10`, with the matching metadata and progress entries. Entries under older keys are no longer used.
