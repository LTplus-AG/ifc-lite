---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

`IfcLinearPlacement` on a sloping IFC 4.3 `IfcGradientCurve` now evaluates `DistanceAlong` along the horizontal `BaseCurve` instead of the 3D sloping curve length, matching IfcOpenShell (documented in Richard Brice's IFC Alignment Geometry Implementation Guide, §8.2.1) and `IfcSectionedSolidHorizontal` (#7584). Previously, products placed at 500 m on a constant grade were shifted back by 25.0 mm at 1 % slope and 624.6 mm at 5 % slope on both straight and circular base curves. Swept-solid `StartParam`/`EndParam` bounds and `IfcSegmentedReferenceCurve` (cant) are unchanged.
