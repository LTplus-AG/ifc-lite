---
"@ifc-lite/mcp": patch
---

Speed up repeated MCP lookups and diagnostics on open models:

- Tool calls that resolve entities by GlobalId (`get_entity`, `get_entities_bulk`, `model_diff`, mutation, bSDD, geometry, viewer, and resource lookups) now build a per-model GlobalId index on first lookup and reuse it on later calls instead of scanning every STEP record, while still applying queued creates, deletes, retypes, and undo.
- `model_door_topology` and `model_diagnose_geometry` now cache their WASM analysis per loaded model and mutation revision so paging, door detail lookups, route paging, and filtered follow-up calls avoid re-running WASM on an unchanged model.
