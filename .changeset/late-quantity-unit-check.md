---
"@ifc-lite/mutations": minor
"@ifc-lite/export": patch
---

Verify deferred quantity file-unit constraints (unreadable units and non-standard SI scales) atomically when `setQuantityExtractor` connects a source or when a base provider is passed to `getQuantitiesForEntity`, preventing a journal loaded before the file from silently inheriting another file's unit. Adds optional `pendingUnit` and `unitSiScale` fields to `QuantityMutation` to track deferred unit checks and retain recorded SI scales across settlement, export/re-import, and undo.
