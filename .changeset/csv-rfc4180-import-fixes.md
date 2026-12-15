---
"@ifc-lite/data": minor
"@ifc-lite/mutations": minor
"@ifc-lite/flow-nodes": patch
"@ifc-lite/viewer": patch
---

Fix seven CSV import defects (#13761). `CsvConnector` now reads CSV through one shared RFC 4180 reader, `parseCsvText` in `@ifc-lite/data` (moved from `@ifc-lite/flow-nodes`, which now imports it). The viewer's Data Connector reads the file through the same reader before a model is chosen, via the newly exported `parseCsv`:

- A quoted cell keeps its line breaks instead of splitting the row, and may follow spaces (`a, "b,c"`). A quote that never closes is now an error, in `table.readCsv` too, instead of reading the rest of the file into one cell.
- A quote inside an unquoted cell is a literal and no longer merges columns.
- A tab-delimited row with an empty first cell keeps its column positions.
- Blank lines before the header are skipped.
- A repeated header gets a `_2`, `_3` … suffix no other header has, and an empty header cell or a cell past the header width is kept as `col<N>` (suffixed if a header already has that name).
- Auto-detected custom property names are never empty (`Column_<N>`) and never shared (`_2` suffix).
- FireRating, LoadBearing, IsExternal, AcousticRating and ThermalTransmittance now auto-map to `Pset_{Class}Common`. It resolves per element to its own common set (`Pset_DoorCommon` on a door, `Pset_WallCommon` on a wall type) through the new `resolveTargetPset` and the now-exported `effectiveClass`, in both `CsvConnector` and the viewer's review-as-changes path.
