---
"@ifc-lite/rules": patch
---

Users copying the README's ad-hoc filter example matched only exact `IfcWall` entities and missed walls stored as `IfcWallStandardCase`. The example now expands wall subtypes with `expandTypes(['IfcWall'], store.schemaVersion)`.
