---
"@ifc-lite/server-bin": patch
---

The server no longer answers from geometry, 2D symbols or data models it cached before the corrections in this release. Its cache keys move to `-json-v10`, `-parquet-v10` (default layout), `-parquet-v11` (shared shapes), `-parquet-optimized-v4`, `-datamodel-v11` and `-symbolic-v6`, with the matching metadata and progress entries, so each file is parsed once more on its next request.
