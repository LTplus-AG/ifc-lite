---
"@ifc-lite/wasm": patch
---

Area profiles now read `IfcBSplineCurveWithKnots` and `IfcRationalBSplineCurveWithKnots` segments of an `IfcCompositeCurve`, such as an arc a desktop authoring tool writes as a NURBS between `IfcIndexedPolyCurve` segments. Before, such a profile did not read. When its extrusion cut an `IfcCsgSolid` or `IfcBooleanResult`, the whole element got no mesh. Separately, when a boolean's second operand, or a solid inside it, fails to mesh (such as an extrusion whose profile does not read, or an `IfcCsgSolid` with an unsupported primitive root), the element is no longer dropped. The failing part is skipped and recorded as an `UnsupportedOperand` CSG failure: the first operand is kept for DIFFERENCE and UNION (INTERSECTION with nothing stays empty), and when the failure sits inside a nested cutter, as much of that cutter is skipped as it takes never to cut away more than the file does. B-spline segments under an `IfcTrimmedCurve` are still not read. A segment whose knots do not fit its degree and control points, or whose weights overflow to points that are not finite, is refused, and sampling a segment counts towards the profile's limit on curve work.

Long smooth B-spline profiles can now exceed the edge segment limit. Their chords follow the curve within the selected tolerance and subdivision counts toward the profile work limit.
