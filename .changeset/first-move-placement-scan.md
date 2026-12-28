---
"@ifc-lite/export": minor
"@ifc-lite/create": patch
---

Shorten the pause on the first move or rotation of an element in a large model. Checking who else uses its placement now reads only the STEP records whose class can refer to a placement, in one pass. `sourceReferencers` and `effectiveReferencers` also accept a function that selects the classes to read.
