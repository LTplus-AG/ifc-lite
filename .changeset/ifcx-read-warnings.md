---
"@ifc-lite/ifcx": patch
---

Opening an IFCX file or a set of layers now warns when the reader skips a malformed mesh, cannot find a child or inheritance target in the active layers, or reads a unitless numeric quantity large enough to lose digits. The warnings give an example from the model. The file still opens and values stay numeric. Does not cover some missing links below a deleted template or every kind of damaged mesh (such as out-of-range face vertex indices).
