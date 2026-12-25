---
"@ifc-lite/mutations": patch
---

Listing and lookup of a property or quantity set now agree after its set was deleted or replaced. A quantity written after its set was deleted shows in a new set, without the unit it had in the deleted one, and is saved. Deleting a set also forgets the quantities that were added to it. When edits are loaded on a file that lacks a set, an edit that a new set replaced no longer comes back. Attach the file's readers before loading edits.
