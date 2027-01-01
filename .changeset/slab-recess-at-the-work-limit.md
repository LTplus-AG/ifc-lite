---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

Plates of a layered slab keep their recess. Such a plate is written as the plate minus the recesses of all layers, and most of those only touch it. They could use up the work limit of the plate, and the recess in the plate itself was then left out: three plates in one model were 239 to 363 litres too big. When a cut is refused at the limit and the box of at least one of these solids only touches that of the plate, the plate is now cut a second time without them. Such a plate can take up to one more work limit to calculate, even if the second attempt isn't used. Elements that stay within the limit don't change (#16102).
