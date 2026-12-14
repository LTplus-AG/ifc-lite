---
"@ifc-lite/export": patch
"@ifc-lite/cli": patch
"@ifc-lite/sdk": patch
"@ifc-lite/sandbox": patch
"@ifc-lite/codegen": patch
"@ifc-lite/cache": patch
"@ifc-lite/data": patch
"@ifc-lite/ifcx": patch
---

Stop exporting internal helpers and types that nothing outside their module uses, and delete the helpers that have no callers. The public API surface is unchanged.
