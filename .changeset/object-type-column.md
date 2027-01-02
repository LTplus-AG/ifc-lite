---
"@ifc-lite/parser": patch
"@ifc-lite/cache": patch
"@ifc-lite/viewer": patch
---

Ordinary parsed elements now populate `ObjectType` in the entity table from the source STEP record instead of leaving it blank, while classes without `ObjectType` (such as type objects) stay empty. Unquoted STEP derived markers (`*`) on spatial and group entities no longer appear as `"*"` in `Description` or `ObjectType`. Cache format 32 reparses older cached models whose `ObjectType` column was empty. Exporting an existing shared room seeded before this change keeps each element's `ObjectType` from the file unless it was explicitly cleared.
