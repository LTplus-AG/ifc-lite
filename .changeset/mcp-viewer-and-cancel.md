---
"@ifc-lite/mcp": patch
---

`createMCPServer` now uses the viewer you pass in. A direct `callTool` that is already cancelled no longer runs the tool, and reports `CANCELLED` when a handler throws on caller cancellation. Over the protocol a cancelled call still gets no reply.
