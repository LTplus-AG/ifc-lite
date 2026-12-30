---
"@ifc-lite/mutations": patch
"@ifc-lite/export": patch
"@ifc-lite/wasm": patch
---

Bind name-wide property and quantity set deletions to their native source record IDs so a deleted set stays deleted after its record is renamed and another set renamed to the deleted set's name keeps all of its members in both the session and STEP exports.
