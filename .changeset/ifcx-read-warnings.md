---
"@ifc-lite/ifcx": patch
---

Opening an IFCX file or a set of layers now warns when the reader skips a malformed mesh, cannot find a child or inheritance target in the active layers, or reads a count large enough to lose digits. The warnings give an example from the model. The file still opens and counts stay numeric.
