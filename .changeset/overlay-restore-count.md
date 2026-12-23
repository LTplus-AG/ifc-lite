---
"@ifc-lite/mutations": minor
---

New: `overlayRestoreCount(view)` tells how often `restoreOverlay` has replaced the edits of a view. Restored edits keep their mutation ids, so an app that notes something per id, for example that an edit was undone, can drop those notes when the count changes. The restore can't do that itself, because the app keeps the notes.
