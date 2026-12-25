---
"@ifc-lite/mutations": patch
---

Undo and redo of many edits no longer repeat work that only one of them needs (#15033). `replayRecord` asks for the state of the overlay only when an earlier edit may show again, an unrecorded write is compared with the edits of its own property or quantity instead of all of the element, and it reads that one quantity instead of the whole set.
