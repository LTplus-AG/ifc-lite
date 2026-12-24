---
"@ifc-lite/mutations": minor
"@ifc-lite/export": patch
"@ifc-lite/viewer": patch
"@ifc-lite/wasm": patch
---

Renaming a property or quantity set through its `Name` attribute (named or positional `@2`) keeps pending member edits and deletions with the set (#15089).

- Pending edits on every element and type owning the renamed set move to the new name, including across repeated renames, renames back to the original name, view merges (`prepareMutationViewMerge`), undo/redo, journal replay, shared rooms, and the Rust mutation-log STEP writer.
- Direct user or script renames throw `SetRenameConflictError` (shown in the viewer in all five UI languages with actionable guidance) only when moving a pending edit or deletion could land on another set of the same element.
- Undo, redo, journal imports, and inbound shared-room operations (`runWithoutRenameRefusal`) never refuse: they apply the rename, leave conflicting edits under the old name, and log a warning.
