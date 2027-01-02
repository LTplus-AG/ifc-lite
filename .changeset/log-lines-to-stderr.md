---
"@ifc-lite/data": patch
"@ifc-lite/create": patch
"@ifc-lite/geometry": patch
"@ifc-lite/query": patch
"@ifc-lite/sdk": patch
"@ifc-lite/server-client": patch
"@ifc-lite/source-bimcollab": patch
"@ifc-lite/source-buildagil": patch
---

Library diagnostic logs (`IFC_DEBUG=true` logger output and Node-reachable `console.log`/`info`/`debug` lines) now write to stderr in Node.js instead of stdout, keeping a consuming program's stdout clean while leaving browser console levels unchanged.
