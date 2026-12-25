---
"@ifc-lite/mutations": patch
---

Listing and lookup of a property or quantity set now agree after its set was deleted or replaced. A quantity written after its set was deleted shows in a new set. Deleting a quantity that was added to a set of the file works, and deleting the set forgets such quantities. When edits are loaded on a file that lacks a set, an edit that a new set replaced no longer comes back. Attach the file's readers before loading edits.
