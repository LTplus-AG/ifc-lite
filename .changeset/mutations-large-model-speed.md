---
"@ifc-lite/mutations": patch
---

Speed up CSV property matching, CSV bulk import, and narrow BulkQueryEngine expressId selections on large models by forwarding named property-set filters, skipping unused class lookups, and reading overlay-created entities without triggering attribute-exposure tracking.
