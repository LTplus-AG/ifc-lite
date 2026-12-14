---
"@ifc-lite/collab-server": patch
"@ifc-lite/drawing-2d": patch
"@ifc-lite/ids": patch
"@ifc-lite/mcp": patch
"@ifc-lite/opencde-foundation": patch
"@ifc-lite/provenance": patch
"@ifc-lite/sdk": patch
"@ifc-lite/server-client": patch
"@ifc-lite/source-bimcollab": patch
---

Stop exporting internal helpers, constants and types that nothing outside their module uses, and delete drawing-2d helpers that became unreferenced. The public API surface is unchanged.
