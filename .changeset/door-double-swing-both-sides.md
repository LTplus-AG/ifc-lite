---
"@ifc-lite/drawing-2d": patch
---

A door whose `OperationType` is `DOUBLE_DOOR_DOUBLE_SWING` is now drawn with a swing arc on both sides of the wall for each leaf. It was drawn like `DOUBLE_DOOR_SINGLE_SWING`, with arcs on the opening side only. `DOUBLE_DOOR_SINGLE_SWING` and every other operation are unchanged.
