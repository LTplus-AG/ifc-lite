---
"@ifc-lite/mutations": patch
---

An exported journal no longer lists an edit that was undone and then abandoned, for example after delete, undo, edit, delete and two undos (#15136). `restoreSetOverlay` with the `before` or `after` that a record stores now undoes or redoes that record, without comparing values.
