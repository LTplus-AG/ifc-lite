---
"@ifc-lite/viewer": patch
---

The totals of the measuring tool now read a quantity that names its own unit in that unit. In a millimetre file, a length of 3 with the unit metre counts as 3 m instead of 0.003 m. A quantity whose own unit cannot be read is left out of the totals, and the tool says how many were left out.
