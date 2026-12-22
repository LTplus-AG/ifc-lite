---
"@ifc-lite/wasm": patch
"@ifc-lite/parser": patch
---

Two malformed-input readings now follow the documented rules. A record whose type is `DATA` before `ISO-10303-21;` (for example `#7=DATA('x');`) no longer hides the header's `FILE_SCHEMA` from the schema reader: it ends the header only where the entity scanner already takes the `DATA` section to start. And `IfcRelDefinesByProperties.RelatingPropertyDefinition` reads references out of a typed value only when it is `IFCPROPERTYSETDEFINITIONSET`: a typed value of another type round one reference, such as `IFCLABEL(#20)` or `IFCOTHERSET(#20)`, names no property definition, as `IFCOTHERSET((#20))` already did, and neither does a typed value inside the definition set (`IFCPROPERTYSETDEFINITIONSET(IFCLABEL(#20))`). A plain set whose first member is a string, such as `('x',#20)`, still reads `#20`. This holds in the WASM decoder and in the parser's `propertyDefinitionRefsOfValue` and byte reader alike.
