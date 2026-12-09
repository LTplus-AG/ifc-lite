---
"@ifc-lite/parser": patch
---

`extractAllEntityAttributes` now names IFC4 and IFC4X3 attributes in the model's own schema. On IFC4X3 files, `IfcAnnotation.PredefinedType` and the other IFC4X3-only slots on classes IFC4 also has were dropped, and renamed slots (`IfcProperty.Specification`) came back under their IFC4 names. Model-diff data hashes of the affected IFC4X3 entities change accordingly. IFC2X3 files keep the IFC4 names, and classes the model's schema lacks still fall back to the bundled schema union.
