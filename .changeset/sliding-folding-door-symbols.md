---
"@ifc-lite/drawing-2d": patch
---

Sliding and folding doors now show their operation in a plan symbol. A `SLIDING_TO_LEFT` or `SLIDING_TO_RIGHT` door draws an arrowhead-tipped arrow beside the leaf, toward local -X or +X, where the old arrow lay exactly on the leaf line and made both read the same. `DOUBLE_DOOR_SLIDING` draws an arrow per panel pointing apart, and `FOLDING_TO_LEFT` and `FOLDING_TO_RIGHT` draw one connected zigzag instead of three disconnected strokes.
