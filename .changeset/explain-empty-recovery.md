---
"@ifc-lite/parser": patch
---

Explain why an empty recovery parse found no readable records. Valid empty DATA sections stay quiet. The validating loaders reject invalid input before publishing a partial store.

If the parser times out waiting for an entity index, its warning now identifies the missing geometry handoff and the fallback scan.
