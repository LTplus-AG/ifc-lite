---
"@ifc-lite/clash": patch
"@ifc-lite/georef-check": patch
"@ifc-lite/flood-check": patch
"@ifc-lite/site-context": patch
"@ifc-lite/flow-nodes": patch
---

Stop exporting internal helpers and types that nothing outside their module uses, and delete the helpers that have no callers. The public API surface is unchanged.
