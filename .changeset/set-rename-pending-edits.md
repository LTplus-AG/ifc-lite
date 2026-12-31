---
"@ifc-lite/mutations": major
"@ifc-lite/sdk": major
"@ifc-lite/export": patch
"@ifc-lite/parser": patch
---

Pending property and quantity edits now follow a set when its `Name` changes, including shared and type-owned sets. STEP export keeps edits with their original set when a sibling reuses the old name.

**Breaking change in `@ifc-lite/mutations` and `@ifc-lite/sdk`**. Local calls to `MutablePropertyView.setAttribute`, `MutablePropertyView.setPositionalAttribute`, `bim.store.setPositionalAttribute` and `bim.mutate.setAttribute` now throw `SetRenameConflictError` before changing the name if a pending edit or deletion could land on another set. Catch this error and choose another name or undo the conflicting edit. Undo, redo, journal import and remote room changes still apply the rename and warn about conflicts.

Migrating `@ifc-lite/sdk` scripts: a script that edits or deletes properties and then renames their set (`Name`, positional index 2) must catch the error. The call throws before it writes, so the set keeps its name and the pending edits stay as they were. Import `SetRenameConflictError` from `@ifc-lite/mutations` for `instanceof`; it names the element (`entityId`), the set (`setId`), `memberName`, `oldName`, `newName` and `kind`. A context connected through a transport receives a plain `Error` whose message begins with `Cannot rename property set` or `Cannot rename quantity set`. A rename with no pending edit to a member of the set, or to a name that no other set of the element uses, works as before.
