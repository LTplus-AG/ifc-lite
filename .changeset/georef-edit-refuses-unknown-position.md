---
"@ifc-lite/viewer": patch
"@ifc-lite/parser": patch
---

Editing one coordinate no longer sets the others to 0 when the viewer cannot see what the file states (#14848).

- When the viewer cannot read a model's georeferencing (for example after processing on a server), it now refuses the edit and says why. Before, it saved the edited value and 0 for the coordinates that were not edited.
- A map unit that cannot be written to an IFC file is refused when it is entered. Before, the export left it out.
- `createSyntheticDataStore` now sets `georeferencing: null` on a store without source bytes: it has no georeferencing, which is not the same as an unknown one.
