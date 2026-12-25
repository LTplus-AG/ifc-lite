---
"@ifc-lite/viewer": patch
"@ifc-lite/collab": minor
"@ifc-lite/parser": minor
"@ifc-lite/create": patch
---

Someone who joins a shared room now sees the quantities of a file in the file's own units, for example 3000 mm, and no longer as 3000 m. This holds for each model in the room, also in feet and inches. A file without a unit assignment is read in metres, as its owner sees it. If the assignment is broken, its units count as unknown. A kind of unit the file does not define, a file whose projects use different units, and a room shared by an older version show the number without a unit, unless the room still holds the file and its units can be read from it. Even then, a kind of quantity of which some have a unit of their own is shown without a unit in a room shared by an older version. In a list with other models, a number whose unit is not known has a question mark and is not added up. The measuring tool leaves such quantities out of its totals too, and both say so.

A quantity with a unit of its own is converted into the unit of the file when the file is shared: 3 m arrive as 3000 in a millimetre file, and no longer as 3. If it cannot be converted, it is shown in its own unit, or without a unit if that is not known, and an export by someone who joined keeps it as the file has it if nobody changed it. In a room shared by an older version, an edit of such a quantity is converted when it is exported, or left out with a warning when its unit cannot be read.

If the project's unit assignment is removed or replaced in this session, the units count as unknown and are no longer those of the file as it was opened.

`ModelSlotRecord` has a new optional field `units`, where `null` marks a unit that the file declares but that cannot be read. New in the parser: `declareProjectUnits`, `declaredProjectUnits`, `measureUnitTypes`, `ProjectUnits.unitForType` and `ProjectUnits.isUnreadable`. In `@ifc-lite/create`, nothing is written in SI any more where a shared file declares a unit that cannot be read, and no new element at all where none of its units is known.
