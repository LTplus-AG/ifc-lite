---
"@ifc-lite/bcf-api": patch
"@ifc-lite/cli": patch
"@ifc-lite/geometry": patch
"@ifc-lite/lca": patch
"@ifc-lite/mutations": patch
"@ifc-lite/parser": patch
"@ifc-lite/renderer": patch
---

Stop exporting internal helpers, constants and types that nothing outside their module uses. The public API surface is unchanged.
