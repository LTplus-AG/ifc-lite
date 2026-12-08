---
"@ifc-lite/parser": patch
---

`extractAllEntityAttributes` now names attributes in the model's own schema. On IFC4X3 files, `IfcAnnotation.PredefinedType` and the other IFC4X3-only slots on classes IFC4 also has were dropped, and renamed slots (`IfcProperty.Specification`) came back under their IFC4 names. IFC2X3 files likewise read their own layout (an IFC2X3 `IfcBuildingElementProxy` reports `CompositionType`, not `PredefinedType`). Classes the model's schema lacks still fall back to the bundled schema union.
