---
"@ifc-lite/wasm": patch
---

Retained face attribution no longer gives a face-set row with no plane (one whose triangles all dropped, or only zero-area slivers remain) a made-up horizontal plane, so nothing can be attributed to it. Two round caps that cross along a diameter are no longer taken for one surface, and a cap point on an arc's chord line is no longer miscounted as outside the profile. Scanning a multi-piece authored row is charged to the product's work budget, and attribution's temporary lists are charged while they exist and refunded afterwards instead of staying charged for the whole product.
