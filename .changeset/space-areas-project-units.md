---
"@ifc-lite/create": minor
"@ifc-lite/viewer": patch
---

A new room gets its areas and its volume in the project's own units (#14947). They were written in m² and m³, so in a file that measures in square feet a room of 12 m² was saved as 12 ft² instead of 129.17 ft². When the file names an area unit that cannot be read, the room goes without areas, and without its volume when the volume unit cannot be read, because their unit would be unknown. This also holds for the new rooms of a split. `SpatialAnchor` has a new optional `readMeasureUnitScale` for this.
