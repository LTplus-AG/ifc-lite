---
"@ifc-lite/mutations": minor
"@ifc-lite/export": patch
"@ifc-lite/cli": patch
"@ifc-lite/mcp": patch
"@ifc-lite/viewer": patch
"@ifc-lite/wasm": patch
---

Refuse renaming a property or quantity set through its `Name` / `@2` attribute when pending edits or deletions on the source or target set name would be orphaned or collide (throwing `SetRenameConflictError`), and emit matching user-facing and export warnings where refusal is not possible (undo, journal replay, shared rooms, and Rust STEP log export). Adds `SetRenameConflictError` and `runWithoutRenameRefusal` to `@ifc-lite/mutations` (Refs #15089).
