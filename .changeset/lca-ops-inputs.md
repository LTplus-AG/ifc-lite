---
"@ifc-lite/viewer": patch
---

LCA operations no longer refuse a write as "models changed" after a visibility, collapse or rename change during the match, and they write the input they were called with even if the caller edits its input object meanwhile.
