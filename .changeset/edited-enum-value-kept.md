---
"@ifc-lite/export": patch
---

Keep an edited `IfcPropertyEnumeratedValue` an enumerated value on export, with its `EnumerationReference`, when the new value is one of the enumeration's values, in both the TypeScript exporter and the Rust mutation-log writer. A value outside the enumeration is still written as a single value.
