---
"@ifc-lite/mutations": major
"@ifc-lite/sdk": major
"@ifc-lite/export": patch
"@ifc-lite/parser": patch
---

Pending property and quantity edits now follow a set when its `Name` changes, including shared and type-owned sets. STEP export keeps edits with their original set when a sibling reuses the old name.

**Breaking change in `@ifc-lite/mutations` and `@ifc-lite/sdk`**. Local calls to `MutablePropertyView.setAttribute`, `MutablePropertyView.setPositionalAttribute`, and `bim.store.setPositionalAttribute` now throw `SetRenameConflictError` before changing the name if a pending edit or deletion could land on another set. Catch this error and choose another name or undo the conflicting edit. Undo, redo, journal import and remote room changes still apply the rename and warn about conflicts.
