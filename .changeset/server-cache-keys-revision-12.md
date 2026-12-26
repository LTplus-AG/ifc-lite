---
"@ifc-lite/server-bin": patch
---

The server reparses files cached before this release’s geometry fixes. Cache keys advance to `-json-v15`, `-parquet-v20` (default layout), `-parquet-v21` (shared shapes), `-parquet-optimized-v9`, `-datamodel-v19` and `-symbolic-v11`, along with their metadata and progress entries. If you open a model by hash alone, upload the original file again first.
