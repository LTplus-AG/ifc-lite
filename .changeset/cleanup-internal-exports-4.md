---
"@ifc-lite/renderer": patch
---

Stop exporting internal helpers, constants and types that nothing outside their module uses, and delete the helpers that have no callers. The public API surface is unchanged.
