---
"@ifc-lite/mcp": patch
---

Speed up MCP tool calls that resolve entities by GlobalId (`get_entity`, `get_entities_bulk`, `model_diff`, mutation, bSDD, geometry, viewer, and resource lookups). Previously every call scanned every STEP record in the model, including non-rooted geometry records. Each loaded model now builds a GlobalId index on first lookup and reuses it on later calls, while still applying queued creates, deletes, retypes, and undo.
