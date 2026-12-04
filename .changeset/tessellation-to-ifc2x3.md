---
"@ifc-lite/export": patch
---

Convert tessellated face sets when exporting an IFC4 or IFC4X3 model to IFC2X3. A closed IfcTriangulatedFaceSet or IfcPolygonalFaceSet is written as an IfcFacetedBrep and an open one (or one whose Closed is unset) as an IfcFaceBasedSurfaceModel, with one shared IfcCartesianPoint per point used and a Brep or SurfaceModel RepresentationType. Normals, a point list's TagList and colour and texture maps (with the lists and texture coordinate records only those maps name) have no IFC2X3 equivalent and are dropped and reported; a face whose loop repeats a point, and an inner loop that does, is left out and counted. An open set is written with one IfcConnectedFaceSet per patch of faces that share a point. This removes the tessellation refusal only: a model can still be refused for other IFC4 content IFC2X3 lacks, such as IfcCartesianPointList2D or IfcIndexedPolyCurve.
