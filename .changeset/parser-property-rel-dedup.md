---
"@ifc-lite/parser": patch
---

Deduplicate large property and quantity set lists in linear time when indexing and reading property relationships, and avoid per-row Set allocations and redundant membership checks for occurrence property relations. Output ordering and membership remain unchanged.
