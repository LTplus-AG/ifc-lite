---
"@ifc-lite/export": patch
---

Keep the range of a bounded numeric property in the IFCX export.

`Ifc5Exporter` wrote `null` for an `IfcPropertyBoundedValue` with a lower and an upper bound. It now writes the range as text, for example `9 [1 – 9]`, as it does for list and enumerated values. Other text in a numeric property is kept as text too. A bounded value with a single bound is still a number.
