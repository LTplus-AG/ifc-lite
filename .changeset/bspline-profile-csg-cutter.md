---
"@ifc-lite/wasm": patch
---

Area profiles now read `IfcBSplineCurveWithKnots` and `IfcRationalBSplineCurveWithKnots` segments of an `IfcCompositeCurve`, such as an arc a desktop authoring tool writes as a NURBS between `IfcIndexedPolyCurve` segments. Before, such a profile did not read. When its extrusion cut an `IfcCsgSolid` or `IfcBooleanResult`, the whole element got no mesh. Separately, when a boolean's second operand, or a solid inside it, fails to mesh (such as an extrusion whose profile does not read, or an `IfcCsgSolid` with an unsupported primitive root), the element is no longer dropped. The failing part is skipped and recorded as an `UnsupportedOperand` CSG failure: the first operand is kept for DIFFERENCE and UNION (INTERSECTION with nothing stays empty), and when the failure sits inside a nested cutter, as much of that cutter is skipped as it takes never to cut away more than the file does. B-spline segments under an `IfcTrimmedCurve` are still not read.
