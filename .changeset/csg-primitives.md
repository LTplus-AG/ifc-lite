---
'@ifc-lite/wasm': patch
'@ifc-lite/server-bin': patch
---

Cylinders, cones and rectangular pyramids (`IfcRightCircularCylinder`, `IfcRightCircularCone`, `IfcRectangularPyramid`) are now drawn, on their own, inside an `IfcCsgSolid` and on either side of a union, intersection or difference. Before, such a part was missing and a cut made with one of them left the host solid. A pyramid is placed with one corner at the origin, as IFC2x3 describes it.
