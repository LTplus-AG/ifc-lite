---
"@ifc-lite/mutations": minor
---

A positional attribute mutation has `oldValueCleared: true` when the slot had been set to `null` before. Its `oldValue` is `null` in that case and also when the slot was never edited, so an undo could not tell the two apart.
