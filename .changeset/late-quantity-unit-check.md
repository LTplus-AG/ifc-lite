---
"@ifc-lite/mutations": patch
"@ifc-lite/export": patch
---

Verify deferred quantity file-unit constraints (unreadable units and non-standard SI scales) atomically when `setQuantityExtractor` connects a source or when a base provider is passed to `getQuantitiesForEntity`, preventing a journal loaded before the file from silently inheriting another file's unit.
