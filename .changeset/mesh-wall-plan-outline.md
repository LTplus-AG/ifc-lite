---
"@ifc-lite/create": patch
"@ifc-lite/viewer": patch
---

Walls stored as meshes (`IfcTriangulatedFaceSet` and `IfcPolygonalFaceSet`, including `PnIndex` and millimetre files) now derive their plan outline from their faces as well as their points:

- A rectangular mesh wall with an extra interior vertex on its top face wins plan-view host selection at a wall junction.
- An L-, T-, C-, stepped or mitred mesh wall places doors, windows and openings at the local wall thickness instead of the whole bounding box, and refuses corners, legs, steps and split sections.
- Extruded L-, T-shaped and curved walls now also use their exact plan outline rings for plan-view host selection (with cavity gaps between leaves still counted as wall).
- Straight walls running at more than 40° to their own placement frame now receive a dedicated refusal message (`hostedPlace.angledWall`) instead of the corner/step message; walls below 40° continue to place the opening square to the placement frame.
- Unsafe or oversized meshes (open, slanted, warped, overlapping, holed, already voided with baked-in openings, broken indices, more than 64 disjoint parts, or more than 2,000 corners / total outline points) keep the bounding-box fallback — such walls can still get a cut that is too deep, as today.
- Valid `PnIndex` subsets keep their picked bounds even when outline extraction is refused, and derived outlines are cached per wall and overlay revision so repeated pointer moves on large meshes do not re-read faces.
