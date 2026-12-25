---
"@ifc-lite/parser": patch
---

A length that is set by name is now read back as a number in every length attribute. The `Width` of L and C profiles, the `Height` of `IfcRectangularPyramid`, `IfcRightCircularCone` and `IfcRightCircularCylinder`, and some attributes of `IfcChamferEdgeFeature` and `IfcRigidOperation` came back as text, such as `"90"`. The exported file was correct before.
