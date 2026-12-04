---
"@ifc-lite/drawing-2d": patch
---

DXF export colours the drawing's linework by lineweight class (one ACI per ISO 128 weight), so a CTB plot style table prints cut, projection, hidden and hatch lines at their own weights. Opened without a CTB, the linework shows in those pen colours instead of black and grey. The file stays R12, which has no lineweight group (#12698).
