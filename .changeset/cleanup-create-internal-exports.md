---
"@ifc-lite/create": patch
---

Stop exporting internal helpers and types that nothing outside their module uses, and delete two helpers with no callers. The public API surface is unchanged.
