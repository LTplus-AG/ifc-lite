---
"@ifc-lite/mcp": patch
---

The MCP safe-write helper is more robust:

- A cancelled write stops sending data, and the helper leaves no partial file.
- Operations that send no file data stop after 60 s instead of hanging.
- It explains why when it cannot start, for example when the Node binary was removed.
- It streams large outputs instead of holding them in memory.
- It removes temporary files a killed helper left behind.

Flow checkpoint stores keep the allowed root that approved them after the model that granted it unloads.
