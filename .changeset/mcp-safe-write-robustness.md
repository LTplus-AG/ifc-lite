---
"@ifc-lite/mcp": patch
---

The MCP safe-write helper is more robust:

- It stops when a tool call is cancelled.
- Operations that send no file data stop after 60 s instead of hanging.
- It explains why when it cannot start, for example when the Node binary was removed.
- It streams large outputs instead of holding three copies in memory.
- It removes temporary files a killed helper left behind.

Flow checkpoint stores keep their allowed root after the model that granted it unloads.
