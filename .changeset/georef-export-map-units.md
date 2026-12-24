---
"@ifc-lite/export": patch
---

Georeferencing edits can state more map units, and old property sets no longer contradict them (#14603).

- `mapUnit` can be `INCH`, `YARD`, `MILE` or a survey unit by its EPSG name (such as `Clarke's link`). It is written as an `IfcConversionBasedUnit` with its exact length. Before, the unit was left out of the file with a warning. A unit IFClite does not know is still left out with that warning.
- When the file also has `ePSet_MapConversion` and `ePSet_ProjectedCRS`, they now get the same values as the `IfcMapConversion` and `IfcProjectedCRS` that are written. Before, they kept the old values, so another program could place the model somewhere else. No property set is created, and other properties in them stay. If the sets cannot hold the new values, or state one as something other than a single value (such as a list), they stay unchanged and `stats.warnings` says so.
