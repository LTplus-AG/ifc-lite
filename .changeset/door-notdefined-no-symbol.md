---
"@ifc-lite/drawing-2d": patch
---

Headless plans no longer draw a left-hinged swing for a door whose `OperationType` is stated as `NOTDEFINED`: IFC4.3 defines it as a lining with no panels, so the door keeps its cut body. A door that states no operation at all still takes the `SINGLE_SWING_LEFT` default.
