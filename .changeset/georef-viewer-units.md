---
"@ifc-lite/viewer": patch
---

Georeferences set in the Location settings are now right in other software too, also when project and map use different length units (#14602).

- A new map position gets the `Scale` that converts project units to map units, for example `0.001` for a millimetre project on a metre map. Before, "Add Coordinates" and older versions of the EPSG choice wrote `Scale` 1, which IFClite corrects for on screen but other software does not.
- Setting or moving the position on a coordinate system that names no map unit now states metres and the matching `Scale`. IFClite always read those numbers as metres, but other software reads them in the project unit. The unit stays stated when you type the old position back, so the export still counts one change; undo takes both back.
- Choosing a coordinate system with another map unit converts Eastings, Northings, height and `Scale`, so the model stays where it is. Before, the old numbers were kept and the model could move by a factor of 1000.
- A `Scale` that IFClite filled in follows a later change of the map unit. A `Scale` you typed is not changed by choosing another map unit by hand.
- Changing one value of a georeference stored in property sets (`ePSet_MapConversion`) keeps its rotation, scale, unit and coordinate system on export. Undoing the choice of a coordinate system on such a file no longer blocks the export.

**Files you exported earlier** from a millimetre, centimetre or foot project may still contain `Scale` 1. They look right in IFClite. To recognise one, open it in a text editor: the last value of `IFCMAPCONVERSION(...)` is the `Scale`, and if it is `1.` or `$` while the project is in millimetres and the map in metres, the file is affected. To repair one, open it, enter the right `Scale` under Site → Location → Coordinate Operation (project unit divided by map unit, so `0.001` for millimetres to metres) and export it again. If Eastings and Northings are right in IFClite, leave them as they are. If an earlier EPSG choice shifted the coordinates, enter the position again too.
