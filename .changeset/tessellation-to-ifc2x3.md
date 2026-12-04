---
"@ifc-lite/export": patch
---

Convert tessellated face sets when exporting an IFC4 or IFC4X3 model to IFC2X3. A closed IfcTriangulatedFaceSet or IfcPolygonalFaceSet is written as an IfcFacetedBrep and an open one (or one whose Closed is unset) as an IfcFaceBasedSurfaceModel, with one shared IfcCartesianPoint per point used and a Brep or SurfaceModel RepresentationType. Normals, a point list's TagList and colour and texture maps (with the lists and texture coordinate records only those maps name) have no IFC2X3 equivalent and are dropped and reported; a face whose loop repeats a point is left out and counted. The export no longer refuses these models.
