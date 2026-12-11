---
"@ifc-lite/pointcloud": patch
"@ifc-lite/collab": patch
"@ifc-lite/extensions": patch
"@ifc-lite/mcp": patch
"@ifc-lite/server-client": patch
"@ifc-lite/query": patch
---

Release the redundant compressed LAZ buffer after opening and report decoder cleanup failures. Preserve error details in collaboration and extension recovery, reject malformed MCP bridge frames, and clarify the types and cleanup paths used by queries and server polling.
