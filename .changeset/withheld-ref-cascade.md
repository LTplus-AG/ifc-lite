---
"@ifc-lite/export": patch
---

STEP exports and merges now remove references to styles and relationships withheld after edits. Lists keep their surviving members. If a required reference is lost, the export omits the dependent record and warns about it.
