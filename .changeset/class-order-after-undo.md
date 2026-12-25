---
"@ifc-lite/mutations": patch
---

Undoing an edit that gave an added record another class puts the record back at its old place in the list of its class. Before, `getNewEntitiesOfType` listed it last.
