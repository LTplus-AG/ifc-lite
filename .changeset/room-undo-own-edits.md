---
"@ifc-lite/viewer": patch
---

In a shared room you can undo and redo your own edits again, also after the model was updated from the room. An undo never takes back an older edit any more in place of one that can no longer be undone, because someone else has changed the same value or removed the element: it says why and changes nothing, and the next undo takes back the edit before it. If someone else changed something else on the same element, your edit can still be undone.
