---
"@ifc-lite/export": minor
"@ifc-lite/mutations": patch
---

`ParquetExporter` now writes the property and quantity sets that a type names in `HasPropertySets`. They were missing from `Properties.parquet` and `Quantities.parquet` unless a relationship also named the type or an edit touched it.

`Quantities.parquet` has two new columns, `Unit` and `UnitSiScale`. `Value` is still the number the model states, so 3 m and 3 mm both read 3; `Value * UnitSiScale` is the size in SI units. Both columns are null for a unit that cannot be read. A count or a plain number has no `Unit` and the scale 1.

`exportBOS` reads one copy of the `MutablePropertyView`, taken when it is called. Edits made while the archive is written no longer reach some of its tables and not others.

`MutablePropertyView` keeps its own copy of a `List` value given to `setProperty` or `createPropertySet`, and its readers return copies. Changing such an array used to change the session without a revision or a journal entry.
