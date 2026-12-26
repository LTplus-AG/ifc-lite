---
"@ifc-lite/viewer": patch
"@ifc-lite/parser": patch
---

Editing one coordinate no longer sets the others to 0 when the viewer cannot see what the file states (#14848).

- When the viewer cannot read a model's georeferencing, for example after processing on a server, it now refuses the edit and says why. Before, it saved the edited value and 0 for the coordinates that were not edited.
- A model that is still being opened beside others keeps the coordinates its file states when one of them is edited.
- `createSyntheticDataStore` now sets `georeferencing: null` on a store without source bytes, an empty source included: it has no georeferencing, which is not the same as an unknown one.
