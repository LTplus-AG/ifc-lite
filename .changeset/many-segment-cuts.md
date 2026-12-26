---
"@ifc-lite/wasm": patch
---

Cuts with a cutter that has thousands of segments no longer compare every cut line on a face with every other one. A cut that is too large to compute is now refused much sooner, and the element stays uncut as before. A cutter with a long straight side made of hundreds of pieces, which used to be refused because of those comparisons, is now cut.
