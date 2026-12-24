---
"@ifc-lite/viewer": patch
"@ifc-lite/parser": patch
---

Editing one coordinate no longer sets the others to 0 when the viewer cannot see what the file states (#14848).

- When the viewer cannot read a model's georeferencing (for example after processing on a server), it now refuses the edit and says why. Before, it saved the edited value and 0 for the coordinates that were not edited.
- Some files name their coordinate system in a property set but state no position. A change to the datum or another detail of that system is now refused until the model has a position. Before, the export wrote position 0 and lost the name and unit of the coordinate system. When a position is entered, the name and unit go along.
- A map unit that cannot be written to an IFC file is refused when it is entered. The same goes for a coordinate system in degrees, such as EPSG:4326: an IFC map position needs a length unit. Before, the export left the unit out.
- `createSyntheticDataStore` now sets `georeferencing: null` on a store without source bytes: it has no georeferencing, which is not the same as an unknown one.
