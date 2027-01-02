---
"@ifc-lite/clash": patch
---

Users copying the README's MEP-vs-Structure rule used exact names (`IfcBeam|IfcColumn|IfcSlab`) that miss standard-case and elemented-case subtypes when element tags carry exact IFC class names. The example now uses wildcard selectors (`IfcBeam*|IfcColumn*|IfcSlab*`) and notes that clash selectors match exact class names without a trailing `*`.
