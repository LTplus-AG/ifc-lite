---
"@ifc-lite/wasm": patch
---

Geometry: a wall cut along an arc that is written as many short segments comes back closed. The clean-up after the cut dropped points of the arc on the flat faces that the faces along the arc keep, and its repair gave up on any face with more than 91 edges.
