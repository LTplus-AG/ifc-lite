---
"@ifc-lite/ifcx": patch
"@ifc-lite/viewer": patch
---

Split computed normals across sharp (>30°) creases for IFCX meshes that omit explicit normals, eliminating pillowy shading and streaks on flat plates and CSG cuts while keeping curved surfaces smooth. Bump `GEOMETRY_OUTPUT_REVISION` to 14 so cached IFCX models pick up the crisp normals.
