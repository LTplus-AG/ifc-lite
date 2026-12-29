---
"@ifc-lite/mcp": patch
---

Restore large IFC integers exactly when undoing edits from older snapshots that omitted the previous value type. Incompatible text still causes the entire undo to fail without changing the model.
