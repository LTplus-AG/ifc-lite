---
"@ifc-lite/viewer": patch
"@ifc-lite/create": patch
"@ifc-lite/parser": minor
---

In a file whose projects have different units, geometry edits of elements outside the first project's units are now refused with a reason. New elements, moves, sizes, copies and storey levels were converted with the first project's unit, so they were written at the wrong size without notice. The warning for such files now says that the 3D view shows every object in its own project's unit, and what still uses the first project's. Read-only streaming keeps its old warning, since it still draws the whole file in the first project's units. `@ifc-lite/parser` exports `OWNERSHIP_LINKS`, the relationships from an object to what it belongs to, those of equal rank together and the strongest first.
