---
"@ifc-lite/mutations": patch
---

Listing and lookup of a property or quantity set now agree after its set was deleted or replaced. A quantity written after its set was deleted shows in a new set, without the unit it had in the deleted one, and is saved. Deleting a set also forgets the quantities that were added to it. When edits are loaded on a file that lacks a set, an edit that a new set replaced no longer comes back. Attach the file's readers before loading edits.

When a set takes the name of one whose last member was moved elsewhere, publishing the rename no longer brings that member back under both names.

A published layer now keeps the deletion of a set that was written again afterwards: until now the old members came back in the layer. For such a set `changeSetToOps` returns a `tombstone-component` and then a `set-component`, so apply the ops in the order given. It leaves out edits that were undone, such as the deletion of an element that was restored, and keeps earlier edits of other members when a set that the file has is created again.
