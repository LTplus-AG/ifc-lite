---
"@ifc-lite/viewer": patch
---

Refreshing models from disk no longer applies unexported edits to a file that has changed since it was opened. The viewer asks first, and discards those edits only if you agree. Edits in unchanged files stay, also in a schedule that is open in the Gantt panel. If such a file cannot be loaded again, "Retry" in the message reads it from disk again and loads it with its edits. If its contents are different by then, the viewer asks before it discards them. Closing that message discards those edits, and another refresh waits until you have done one or the other. A single unchanged model with edits stays open instead of being opened anew without them. Discarding edits this way does not change a shared room.

The message after a refresh now appears only for models that are really open again, and names the files that failed. It used to report success also when a file could not be loaded, or when another file had been opened meanwhile.
