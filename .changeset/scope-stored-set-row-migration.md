---
"@ifc-lite/mutations": patch
---

Scope legacy saved-session row migration in `settleStoredRows` to the exact entity, kind, set, and row value dropped from an unmarked pre-`ownRows` whole-set record, and ignore undone writes when reassigning live rows.
