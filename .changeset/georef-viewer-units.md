---
"@ifc-lite/viewer": patch
---

Location edits now record the scale between project and map units when exporting IFC. A millimetre project on a metre map uses `Scale` 0.001. When the file leaves the map unit blank, placing the model records the metre unit used for the displayed coordinates.

Choosing a coordinate system with different units converts Eastings, Northings, height and Scale together. Editing the map unit by hand keeps the numbers you entered and adjusts an automatically calculated Scale. Changing back to the earlier unit restores the earlier Scale. Map unit names are read as whole words, so a decametre is no longer taken for a metre. Changing one field in a georeference stored in property sets carries the other values into the exported coordinate system and conversion.

Earlier exports may have a Scale of 1 or no Scale, even when the units differ. To repair a file that looks right in the viewer, set Scale under Site → Location → Coordinate Operation to the project unit divided by the map unit, then export again. If a previous change of coordinate system shifted the position, enter the correct coordinates again too.
