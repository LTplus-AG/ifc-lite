---
"@ifc-lite/viewer": patch
---

Exported georeferences are right for more units (#14603).

- **Projects in inches:** changing a georeference stored in property sets now writes the inch as map unit. Before, the exported file opened about 40 times too far away: 2,600,002 m became 102,362,207 m.
- **Coordinate systems with a survey unit or kilometres:** choosing one of the 32 EPSG systems that use Clarke, Indian, Sears or Gold Coast units, links, the German legal metre or kilometres now writes that unit. Before, the unit was missing in the file, and a millimetre project opened 1000 times too far away.
- **Older property sets in the same file:** when an IFC2X3 file with a georeference in property sets is exported as IFC4, the property sets now get the same values as the new georeference. Before, they kept the old ones.

If you exported such a file earlier, open it, choose the coordinate system again, check Eastings and Northings, and export it again.
