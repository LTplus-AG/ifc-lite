---
"@ifc-lite/spatial": patch
---

Building a spatial index now scans shared vertices once for consecutive mesh parts in the same processing slice. Each part keeps its own world bounds and query results.
