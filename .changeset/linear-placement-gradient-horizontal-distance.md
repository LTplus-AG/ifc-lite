---
"@ifc-lite/wasm": patch
---

`IfcLinearPlacement` on a sloping IFC 4.3 `IfcGradientCurve` now evaluates `DistanceAlong` along the horizontal `BaseCurve` instead of the 3D sloping curve length, matching `IfcSectionedSolidHorizontal` (#7584), the buildingSMART Alignment Geometry Implementation Guide, and IfcOpenShell. Previously, products placed at 500 m on a constant grade were shifted back by 25.0 mm at 1 % slope and 624.6 mm at 5 % slope on both straight and circular base curves. Swept-solid `StartParam`/`EndParam` bounds (`#9968`) and `IfcSegmentedReferenceCurve` (cant) are unchanged.
