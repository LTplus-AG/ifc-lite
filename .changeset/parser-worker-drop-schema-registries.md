---
"@ifc-lite/parser": patch
---

Keep the three generated EXPRESS schema registries, the main-thread on-demand attribute readers, the exceptional-relationship fallback, and the georeference reader out of the parser worker's startup bundle by answering worker-side schema lookups from compact derived tables, lazy-loading exceptional relationship indexing only when unverified or missing rows occur, and loading worker georeferencing through the existing deferred publisher chunk.
