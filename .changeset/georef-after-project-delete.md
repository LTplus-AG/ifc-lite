---
"@ifc-lite/parser": patch
"@ifc-lite/export": minor
"@ifc-lite/sdk": minor
"@ifc-lite/wasm": minor
"@ifc-lite/server-bin": minor
"@ifc-lite/viewer": patch
---

Georeferencing a file with several projects after an edit deleted one of them.

- `bim.georef.set` with `replace` works again when the session deleted the first project and the georeference belongs to a later one in another length unit. It was refused with `NO_ANCHOR`.
- The values of a georeference are in the length unit of the project the opened file names. If the session deleted that project and no context or site that is left is known to be in the same unit, no new georeference is written, and the message says so: `bim.georef.set` refuses, and both STEP exporters warn with the new code `georefDeletedProject`. Before, the georeference was saved at a wrong size, 1000 times too large or too small between metres and millimetres, without a message. Projects in the same unit, and files with one project, are saved as before.
- `bim.georef` no longer calls convention property sets "not attached to any object" when one relationship names them together in an `IfcPropertySetDefinitionSet`.
