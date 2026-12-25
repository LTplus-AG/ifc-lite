---
"@ifc-lite/export": patch
---

Georeferencing edits can state more map units (#14603).

- `mapUnit` can be `INCH`, `YARD`, `MILE` or a survey unit by its EPSG name (such as `Clarke's link`). It is written as an `IfcConversionBasedUnit` with its exact length. Before, the unit was left out of the file with a warning. A unit IFClite does not know is still left out with that warning.
