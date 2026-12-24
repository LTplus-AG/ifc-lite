---
"@ifc-lite/renderer": patch
"@ifc-lite/viewer": patch
---

Opening the same file again draws its parts in the same order, so see-through parts blend to the same colours, for example with "Fade the rest (X-Ray)". Before, the order followed the order in which the shapes were loaded. Repeated parts can still differ from load to load in very large models.
