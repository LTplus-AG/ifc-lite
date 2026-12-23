---
"@ifc-lite/server-bin": patch
---

The server parses files again that it cached before the corrections in this release. Its cache keys move to `-json-v11`, `-parquet-v12` (default layout), `-parquet-v13` (shared shapes), `-parquet-optimized-v5`, `-datamodel-v12` and `-symbolic-v7`, with the matching metadata and progress entries. Entries under older keys are no longer used.
