---
"@ifc-lite/mcp": patch
---

Extract tool execution dispatch from `server.ts` into `tool-dispatch.ts` and read inspection tools from `tools/query.ts` into `tools/query-inspect.ts` under 400 lines, and eliminate remaining type-cast escape hatches.
