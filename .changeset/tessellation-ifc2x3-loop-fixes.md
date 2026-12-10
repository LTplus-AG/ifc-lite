---
"@ifc-lite/export": patch
---

Correct IFC2X3 tessellation conversion. Use `IfcFaceBound.Orientation` to reverse a hole whose loop winds the same way as its outer loop. Remove redundant closing vertices even when the same coordinates appear at different indices. Write face sets declared closed as `IfcFaceBasedSurfaceModel` when their edges do not each occur exactly twice. Report lossless face-set rewrites in the conversion loss preview's converted list without setting hasLoss.
