---
"@ifc-lite/viewer": patch
"@ifc-lite/collab": minor
"@ifc-lite/parser": minor
"@ifc-lite/create": patch
---

Someone who joins a shared room now sees the quantities of a file in the file's own units, for example 3000 mm, and no longer as 3000 m. This holds for each model in the room, also in feet and inches. A file that defines no units at all is read in metres, as its owner sees it. A kind of unit the file does not define, a file whose projects use different units, and a room shared by an older version show the number without a unit, unless the room still holds the file and its units can be read from it. In a list with other models, a number whose unit is not known has a question mark and is not added up. The measuring tool leaves such quantities out of its totals too, and both say so.

`ModelSlotRecord` has a new optional field `units`. New in the parser: `declareProjectUnits`, `declaredProjectUnits`, `measureUnitTypes` and `ProjectUnits.unitForType`.
