---
"@ifc-lite/export": patch
---

Keep an edited `IfcPropertyEnumeratedValue` an enumerated value on export, with its `EnumerationReference`, when the new value is one of the enumeration's values, in both the TypeScript exporter and the Rust mutation-log writer. A value outside the enumeration is still written as a single value. Only the enumeration as the source wrote it is trusted: when the same session edited that enumeration's `EnumerationValues` (or retyped or deleted it), the value is written as a single value. A member the session retyped or deleted itself is likewise written as a single value, and a value longer than 4096 characters is written as a single value rather than split. An enumeration of `IfcDate`, `IfcDateTime`, `IfcTime` or `IfcDuration` members is carried like one of labels.
