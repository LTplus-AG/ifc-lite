---
"@ifc-lite/data": patch
"@ifc-lite/cli": patch
"@ifc-lite/collab-server": patch
"@ifc-lite/create": patch
"@ifc-lite/geometry": patch
"@ifc-lite/query": patch
"@ifc-lite/sdk": patch
"@ifc-lite/server-bin": patch
"@ifc-lite/server-client": patch
"@ifc-lite/source-bimcollab": patch
"@ifc-lite/source-buildagil": patch
---

Library diagnostic, timing and progress logs now stay quiet by default in Node.js and write to stderr when `IFC_DEBUG=true` (or an explicit debug flag is passed), keeping a consuming program's stdout clean while preserving genuine warnings, CLI payloads/help/version output, and original browser/worker console levels.
