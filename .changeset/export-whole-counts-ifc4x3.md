---
"@ifc-lite/export": patch
"@ifc-lite/wasm": patch
---

Write counts as whole numbers in IFC4X3, whose `IfcCountMeasure` is an integer.

A count set in the session was written as `3.` or `2.5`, which is not valid there. It is now `3`, and a fraction is rounded and listed in `stats.warnings` and `stats.changedValues`. This holds for quantity sets of elements and types, for properties, and for an `IfcCountMeasure` set directly on a record. A count quantity from 1e21 is an error, as IFC4X3 has no way to write it. IFC2X3 and IFC4 files keep the fraction.

The Rust writer (`exportStep`) does the same. It also rounds a whole number given with its type, such as `IfcInteger`, instead of cutting the fraction off, and names it.
