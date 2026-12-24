---
"@ifc-lite/wasm": patch
---

Refuse out-of-range alignment stations (< 0 or past the bounded curve length) consistently across `IfcLinearPlacement`, `IfcSectionedSolidHorizontal`, and `AlignmentAxis::evaluate`, and share `IfcPointByDistanceExpression.DistanceAlong` `IfcParameterValue` conversion/refusal between `IfcLinearPlacement` and `IfcSectionedSolidHorizontal` (#15022).
