---
"@ifc-lite/export": patch
---

Merging files that hold the same product no longer writes the shape and placement of the copy that was dropped. They had no owner, so the merged file was invalid. Records another written record still uses are kept, and styled items, layer assignments and shape aspects that pointed at a removed record are removed or shortened.
