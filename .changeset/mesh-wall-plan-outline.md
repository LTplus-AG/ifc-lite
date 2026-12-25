---
"@ifc-lite/create": patch
"@ifc-lite/viewer": patch
---

Walls stored as meshes (`IfcTriangulatedFaceSet` and `IfcPolygonalFaceSet`, including `PnIndex` and millimetre files) now derive their plan outline from their faces as well as their points. A rectangular mesh wall with an extra interior vertex on its top face wins plan-view host selection at a wall junction, and an L-, T-, C- or stepped mesh wall places openings and doors at the local wall thickness instead of the whole bounding box. Unsafe meshes (open, slanted, warped, overlapping, holed, or with broken indices) keep the bounding-box fallback, and derived outlines are cached per wall and overlay revision.
