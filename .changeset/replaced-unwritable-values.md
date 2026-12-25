---
"@ifc-lite/export": patch
"@ifc-lite/wasm": patch
---

A number that an attribute cannot hold no longer stops the export when a later edit of the same record replaced it.

A whole-number attribute has no STEP spelling from 1e21 on. When such a value was set and then cleared or corrected, the export still stopped with an error. It now stops only if the value is still there once all edits of the record are applied.
