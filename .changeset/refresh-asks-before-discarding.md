---
"@ifc-lite/viewer": patch
---

Refreshing models from disk no longer applies unexported edits to a file that has changed since it was opened. The viewer asks first, and discards those edits only if you agree. Files that are unchanged keep their edits, and a single unchanged model is no longer reopened without them.

The message after a refresh now appears only for models that are really open again, and names the files that failed. It used to report success also when a file could not be loaded, or when another file had been opened meanwhile.
