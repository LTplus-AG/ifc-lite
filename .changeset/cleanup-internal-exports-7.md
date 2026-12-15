---
"@ifc-lite/ai": patch
"@ifc-lite/bcf": patch
"@ifc-lite/collab": patch
"@ifc-lite/extensions": patch
"@ifc-lite/flow": patch
"@ifc-lite/host-protocol": patch
"@ifc-lite/ids-authoring": patch
"@ifc-lite/lists": patch
"@ifc-lite/load-trace": patch
"@ifc-lite/pointcloud": patch
"@ifc-lite/query": patch
"@ifc-lite/rules": patch
"@ifc-lite/source-dalux": patch
---

Stop exporting internal helpers, constants and types that nothing outside their module uses, and delete the few helpers with no callers. The public API surface is unchanged.
