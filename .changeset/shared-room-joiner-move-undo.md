---
"@ifc-lite/viewer": patch
---

In a shared room that you joined, moving or turning an element of the original file can now be undone and redone, for you and for everyone else in the room. Before, no undo step was recorded, so Undo took back an older edit instead without a word.

When someone else has moved, turned or deleted the same element since, Undo changes nothing and says why. The next Undo goes on with your edit before it.

When someone else changes the georeferencing after you did, Undo and Redo now say that your change is gone before they go on with an older edit.
