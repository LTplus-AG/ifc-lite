---
'@ifc-lite/wasm': patch
---

An operand that is empty because the file describes it so, such as the intersection of two solids that lie apart, no longer counts as a failed cut. An operand that comes out empty because its own calculation failed is still reported.
