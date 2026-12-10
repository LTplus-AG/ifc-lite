---
"@ifc-lite/export": patch
---

IFC2X3 tessellation conversion: a face set declared closed is written as an `IfcFacetedBrep` only when every edge is met once in each direction, with each loop read the way it is written. A closed set with a face wound against its neighbours is now written as an `IfcFaceBasedSurfaceModel`, as an open one already is. A closed set whose edges pass that directed-edge check but whose parts touch at a single point without sharing an edge there is refused, naming the set, since an `IfcClosedShell` must be a 2-manifold; the loss preview reports it blocked.
