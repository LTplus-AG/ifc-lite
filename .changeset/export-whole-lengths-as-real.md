---
"@ifc-lite/export": patch
"@ifc-lite/wasm": patch
---

Write a whole number in every length attribute with a decimal point.

A new L or C profile with a width of 100 was written with `100`, which is not valid STEP for a length. It is now `100.`. The same holds for the height of `IfcRectangularPyramid`, `IfcRightCircularCone` and `IfcRightCircularCylinder`, for the width and height of `IfcChamferEdgeFeature` in IFC2X3 and for the height of `IfcRigidOperation` in IFC4X3. If one of these attributes is set by name to text that is not a number, the edit is left out with a warning, as for the other lengths. The Rust writer (`exportStep`) does the same.
