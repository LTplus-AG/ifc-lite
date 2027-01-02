---
"@ifc-lite/mutations": patch
---

Users copying the README's bulk update examples got an empty `entityTypes` array that bypassed the type filter and edited every entity in the model. The examples now pass `IfcTypeEnum.IfcWall` and `IfcTypeEnum.IfcWallStandardCase` explicitly and warn that an empty `entityTypes` list targets all entities.
