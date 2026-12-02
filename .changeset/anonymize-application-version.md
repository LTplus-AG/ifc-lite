---
"@ifc-lite/export": patch
---

`anonymize` no longer writes `$` into `IfcApplication.Version`, which is
mandatory in IFC2X3, IFC4 and IFC4X3 and made the anonymized file fail schema
validation ("Attribute not optional"). The original build string is still
dropped; each application now gets its own `Anonymous-<n>` value, so two
applications of one tool keep a unique (ApplicationFullName, Version) pair
(UNIQUE rule UR2).
