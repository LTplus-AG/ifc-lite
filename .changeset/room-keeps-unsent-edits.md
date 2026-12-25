---
"@ifc-lite/viewer": patch
---

If you join a shared room, edits that the room does not carry, such as quantities, a changed class, raw attribute values and bulk edits, are no longer lost as soon as anything in the room changes. They stay on their element as unsaved changes, with undo and redo. If the element, or something the edit refers to, was removed by someone else, the edit is dropped and a message names it.
