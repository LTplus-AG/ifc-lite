---
"@ifc-lite/export": patch
---

STEP export and subset export now write the records of the opened file in the order they have in that file (#14624).

Before, both wrote them by record number. If a file had its records in another order, saving it changed the order of an element's property sets, even without an edit. When an element has two sets with the same name, a later edit by name could then reach the other set.

Property records that were indexed separately on large files are also written at their own place now, not after all other records.
