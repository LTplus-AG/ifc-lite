---
"@ifc-lite/data": minor
"@ifc-lite/mutations": minor
"@ifc-lite/flow-nodes": minor
"@ifc-lite/viewer": patch
---

Fix seven CSV import defects (#13761). `CsvConnector` now reads CSV through one shared RFC 4180 reader, `parseCsvText` in `@ifc-lite/data` (moved from `@ifc-lite/flow-nodes`, which now imports it). The viewer's Data Connector reads the file through the same reader before a model is chosen, via the newly exported `parseCsv`:

- A quoted cell keeps its line breaks instead of splitting the row. A quote that never closes is now an error in `CsvConnector` instead of reading the rest of the file into one cell.
- A quote inside an unquoted cell is a literal and no longer merges columns.
- A tab-delimited row with an empty first cell keeps its column positions.
- Blank lines before the header are skipped. A header of empty cells (`,`) is still a header.
- A repeated header gets a `_2`, `_3` … suffix no other header has, and an empty header cell or a cell past the header width is kept as `col<N>` (suffixed if a header already has that name). Only a record that has such an extra cell carries its key, so one wide record no longer widens every row. A `__proto__` header is an ordinary column. With `skipEmpty: false`, empty records are kept, a blank last line included.
- Auto-detected custom property names are never empty (`Column_<N>`) and never shared (`_2` suffix).
- FireRating, LoadBearing, IsExternal, AcousticRating and ThermalTransmittance now auto-map to `Pset_{Class}Common`. It resolves per element to its own common set (`Pset_DoorCommon` on a door, `Pset_WallCommon` on a wall type) through the new `resolveTargetPset` and the now-exported `effectiveClass`, in both `CsvConnector` and the viewer's review-as-changes path.

Reader behaviour changes for other callers:

- `@ifc-lite/data` `parseCsvText(text, options)` takes `delimiter`, `strict`, `unclosedQuote` (`'lenient'` by default, as before, or `'error'`; strict mode always throws), `skipLeadingBlankLines` and `keepBlankLastLine`. Its defaults read as the flow-nodes reader did, apart from the changes below.
- `@ifc-lite/flow-nodes` `table.readCsv` now fails on a quote that never closes (it opts into `'error'`) instead of reading the rest of the file into one cell.
- In non-strict mode (`table.readCsv`, `CsvConnector`), a quote after spaces now opens a quoted cell: `W1, "a,b"` reads as `W1` and `a,b`, where `table.readCsv` used to read three cells, ` "a` and `b"` among them.
- The Influx reader reads in strict mode, which still rejects an unclosed quote and a quote after spaces as before.
- In every mode, the Influx reader included, a quoted empty last record (`""`) is now kept instead of being dropped as a trailing blank line.
