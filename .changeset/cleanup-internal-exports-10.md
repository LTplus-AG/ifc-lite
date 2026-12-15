---
"@ifc-lite/create": patch
"create-ifc-lite": patch
"@ifc-lite/drawing-2d": patch
"@ifc-lite/export": patch
"@ifc-lite/geometry": patch
"@ifc-lite/ids": patch
"@ifc-lite/mcp": patch
"@ifc-lite/parser": patch
"@ifc-lite/renderer": patch
"@ifc-lite/server-client": patch
"@ifc-lite/viewer-embed": patch
---

Stop exporting internal helpers, constants and types that nothing outside their module uses, and delete parser, renderer and viewer-embed helpers that became unreferenced. The public API surface is unchanged.
