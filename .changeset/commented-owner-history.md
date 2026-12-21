---
"@ifc-lite/export": patch
"@ifc-lite/wasm": patch
---

An IFC2X3 downgrade now fills OwnerHistory even when a STEP comment contains punctuation around the record header. When the export has no owner history to reuse, the warning counts those records too.
