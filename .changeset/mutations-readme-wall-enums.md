---
"@ifc-lite/mutations": patch
---

Users copying the README's bulk update examples got an empty `entityTypes` array that disabled the type filter, so without another filter every eligible entity was edited. The examples now pass `IfcTypeEnum.IfcWall` and `IfcTypeEnum.IfcWallStandardCase` explicitly and warn that an empty `entityTypes` or `expressIds` list filters nothing.
