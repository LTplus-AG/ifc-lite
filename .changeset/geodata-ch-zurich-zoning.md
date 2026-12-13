---
"@ifc-lite/geodata-ch": minor
---

New `zurichZoningAtPoint(x, y)`: the land-use zone and noise sensitivity level at a point in the canton of Zurich, read from the canton's ÖREB cadastre WFS. Each zone carries its municipal code and name, the cantonal zone type, legal status, and only the limits the municipality recorded (full storeys, floor area ratio, building height, residential share, …). Nothing is filled in from per-zone defaults. Features are tested against the point, not only their envelope. Outside the canton the result is empty.
