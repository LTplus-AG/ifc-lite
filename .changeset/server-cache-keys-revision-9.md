---
"@ifc-lite/server-bin": patch
---

The server no longer uses what it cached before the geometry corrections in this release. It parses a file again the next time a client uploads it. **A model opened only by its hash answers `404` until you upload the original file again.** If old and new servers run side by side during the update, open a model again afterwards if its properties are missing or outdated. Its cache keys move to `-json-v12`, `-parquet-v14` (default layout), `-parquet-v15` (shared shapes), `-parquet-optimized-v6`, `-datamodel-v13` and `-symbolic-v8`, with the matching metadata and progress entries.
