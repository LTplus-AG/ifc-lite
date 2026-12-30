---
"@ifc-lite/viewer": patch
---

In a shared room, new and deleted elements can now be undone and redone after the model was built again because of someone else's change. An element comes back as the room had it, with its place, its properties and its shape, and the older edits you made on it can then be undone too. When someone else changed the element since, your step does nothing and says so. When something in the room still refers to a new element, it stays until that is no longer the case. Tools that failed on an element someone else had added now work on it.
