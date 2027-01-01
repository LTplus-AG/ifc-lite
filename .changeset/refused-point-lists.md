---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

A profile whose point list holds a row that does not start with two numbers is now left out and counted, instead of drawn with the wrong corners. A B-spline surface with no control points, or with an empty row of them, is also left out and counted, instead of drawn as triangles at or towards the origin.
